'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const ROOT = __dirname;
const MAX_BODY_BYTES = 16 * 1024;
const MAX_PROOF_BODY_BYTES = 6 * 1024 * 1024;
const MAX_SCREENSHOT_BYTES = 4 * 1024 * 1024;
const AFRICASTALKING_USERNAME = process.env.AFRICASTALKING_USERNAME || '';
const AFRICASTALKING_API_KEY = process.env.AFRICASTALKING_API_KEY || '';
const AFRICASTALKING_SENDER_ID = process.env.AFRICASTALKING_SENDER_ID || '';
const ADMIN_NOTIFICATION_PHONE = process.env.ADMIN_NOTIFICATION_PHONE || '';
const PAYMENT_OPTIONS = Object.freeze({
    eight_team: Object.freeze({ name: '8-Team Tournament', amountKes: 20 }),
    four_team: Object.freeze({ name: '4-Team Tournament', amountKes: 50 }),
    friendly: Object.freeze({ name: 'Friendly Match', amountKes: 100 })
});
const MIME_TYPES = Object.freeze({
    '.css': 'text/css; charset=utf-8',
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8'
});

function loadEnvironmentFile() {
    const environmentFile = path.join(ROOT, '.env');
    if (!fs.existsSync(environmentFile)) {
        return;
    }

    const contents = fs.readFileSync(environmentFile, 'utf8');
    for (const rawLine of contents.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || line.startsWith('#')) {
            continue;
        }

        const separator = line.indexOf('=');
        if (separator <= 0) {
            throw new Error('Invalid .env line: expected KEY=value.');
        }

        const key = line.slice(0, separator).trim();
        let value = line.slice(separator + 1).trim();
        if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
            value = value.slice(1, -1);
        }
        if (!process.env[key]) {
            process.env[key] = value;
        }
    }
}

loadEnvironmentFile();

const PAYSTACK_SECRET_KEY = process.env.PAYSTACK_SECRET_KEY || '';
const SUPABASE_URL = (process.env.SUPABASE_URL || '').replace(/\/+$/, '');
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const SUPABASE_STORAGE_BUCKET = process.env.SUPABASE_STORAGE_BUCKET || 'win-proofs';
const PORT = Number.parseInt(process.env.PORT || '3000', 10);
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const ROOM_PRESENCE_TTL_MS = 45 * 1000;
const ROOM_MODES = Object.freeze({
    duel: Object.freeze({ name: '1v1 Match Room', capacity: 2, paymentEventId: 'friendly' }),
    four_team: Object.freeze({ name: '4-Player Tournament Room', capacity: 4, paymentEventId: 'four_team' }),
    eight_team: Object.freeze({ name: '8-Player Tournament Room', capacity: 8, paymentEventId: 'eight_team' })
});
const payments = new Map();
const users = new Map();
const submissions = new Map();
const submissionsInProgress = new Set();
const sessions = new Map();
const rooms = new Map();
let roomJoinQueue = Promise.resolve();

class HttpError extends Error {
    constructor(statusCode, message) {
        super(message);
        this.statusCode = statusCode;
    }
}

function validateSupabaseConfiguration() {
    let url;
    try {
        url = new URL(SUPABASE_URL);
    } catch {
        throw new Error('Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in .env before starting the server.');
    }

    const isLocalHttp = ['localhost', '127.0.0.1'].includes(url.hostname) && url.protocol === 'http:';
    if ((!isLocalHttp && url.protocol !== 'https:')
        || !SUPABASE_SERVICE_ROLE_KEY
        || !/^[a-z0-9][a-z0-9._-]{1,61}[a-z0-9]$/i.test(SUPABASE_STORAGE_BUCKET)) {
        throw new Error('Supabase configuration is invalid. Check the URL, service-role key, and storage bucket in .env.');
    }
}

async function supabaseRequest(resource, options = {}) {
    let response;
    try {
        response = await fetch(`${SUPABASE_URL}${resource}`, {
            ...options,
            signal: AbortSignal.timeout(20000),
            headers: {
                apikey: SUPABASE_SERVICE_ROLE_KEY,
                Authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`,
                ...(options.headers || {})
            }
        });
    } catch (error) {
        throw new Error(`Could not reach Supabase: ${error.message}`);
    }

    const responseText = await response.text();
    let result = null;
    if (responseText) {
        try {
            result = JSON.parse(responseText);
        } catch {
            if (response.ok) {
                throw new Error('Supabase returned an invalid response.');
            }
        }
    }

    if (!response.ok) {
        const error = new Error(`Supabase request failed with HTTP ${response.status}.`);
        error.status = response.status;
        error.code = result && typeof result.code === 'string' ? result.code : '';
        throw error;
    }

    return result;
}

async function loadSupabaseTable(table, orderColumn) {
    const rows = [];
    const pageSize = 1000;
    for (let offset = 0; ; offset += pageSize) {
        const query = new URLSearchParams({
            select: '*',
            order: `${orderColumn}.asc`
        });
        const page = await supabaseRequest(`/rest/v1/${table}?${query}`, {
            headers: {
                Range: `${offset}-${offset + pageSize - 1}`,
                'Range-Unit': 'items'
            }
        });
        if (!Array.isArray(page)) {
            throw new Error(`Supabase returned an invalid ${table} result.`);
        }
        rows.push(...page);
        if (page.length < pageSize) {
            return rows;
        }
    }
}

function toUserRow(user) {
    return {
        id: user.id,
        full_name: user.fullName,
        email: user.email,
        phone_number: user.phoneNumber,
        contact: user.contact,
        efootball_name: user.efootballName,
        password_salt: user.passwordSalt,
        password_hash: user.passwordHash,
        created_at: user.createdAt
    };
}

function toPaymentRow(payment) {
    return {
        reference: payment.reference,
        event_id: payment.eventId,
        event_name: payment.eventName,
        payer_email: payment.payerEmail || null,
        payer_phone: payment.payerPhone || null,
        amount_minor: payment.amountMinor,
        currency: payment.currency,
        status: payment.status,
        message: payment.message || '',
        created_at: payment.createdAt
    };
}

function toSubmissionRow(submission) {
    return {
        id: submission.id,
        reference: submission.reference,
        event_id: submission.eventId,
        event_name: submission.eventName,
        mpesa_name: submission.mpesaName,
        mpesa_phone: submission.mpesaPhone,
        efootball_name: submission.efootballName,
        screenshot_path: submission.screenshotPath,
        screenshot_mime_type: submission.screenshotMimeType,
        screenshot_size_bytes: submission.screenshotSizeBytes,
        submitted_at: submission.submittedAt
    };
}

function toRoomRow(room) {
    return {
        id: room.id,
        mode: room.mode,
        capacity: room.capacity,
        created_at: room.createdAt
    };
}

function toRoomMessageRow(roomId, message) {
    return {
        id: message.id,
        room_id: roomId,
        user_id: message.userId,
        sender_name: message.sender,
        message: message.text,
        created_at: message.createdAt
    };
}

async function insertSupabaseRow(table, row) {
    await supabaseRequest(`/rest/v1/${table}`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            Prefer: 'return=minimal'
        },
        body: JSON.stringify(row)
    });
}

async function updateSupabasePayment(payment) {
    const query = new URLSearchParams({ reference: `eq.${payment.reference}` });
    const rows = await supabaseRequest(`/rest/v1/payments?${query}`, {
        method: 'PATCH',
        headers: {
            'Content-Type': 'application/json',
            Prefer: 'return=representation'
        },
        body: JSON.stringify(toPaymentRow(payment))
    });
    if (!Array.isArray(rows) || rows.length !== 1) {
        throw new Error('Supabase could not update the expected payment record.');
    }
}

function getSupabaseStorageObjectUrl(objectPath) {
    const encodedBucket = encodeURIComponent(SUPABASE_STORAGE_BUCKET);
    const encodedPath = objectPath.split('/').map(encodeURIComponent).join('/');
    return `/storage/v1/object/${encodedBucket}/${encodedPath}`;
}

async function uploadSupabaseObject(objectPath, contents, contentType) {
    await supabaseRequest(getSupabaseStorageObjectUrl(objectPath), {
        method: 'POST',
        headers: {
            'Content-Type': contentType,
            'x-upsert': 'false'
        },
        body: contents
    });
}

async function deleteSupabaseObject(objectPath) {
    await supabaseRequest(`/storage/v1/object/${encodeURIComponent(SUPABASE_STORAGE_BUCKET)}`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prefixes: [objectPath] })
    });
}

async function persistPaymentStatus(payment, status, message) {
    const updatedPayment = { ...payment, status, message };
    await updateSupabasePayment(updatedPayment);
    Object.assign(payment, updatedPayment);
}

async function initializeSupabaseData() {
    validateSupabaseConfiguration();
    const [userRows, paymentRows, submissionRows] = await Promise.all([
        loadSupabaseTable('player_accounts', 'id'),
        loadSupabaseTable('payments', 'reference'),
        loadSupabaseTable('win_submissions', 'id')
    ]);

    for (const row of userRows) {
        users.set(row.id, {
            id: row.id,
            fullName: row.full_name,
            email: row.email,
            phoneNumber: row.phone_number,
            contact: row.contact,
            efootballName: row.efootball_name,
            passwordSalt: row.password_salt,
            passwordHash: row.password_hash,
            createdAt: row.created_at
        });
    }

    for (const row of paymentRows) {
        payments.set(row.reference, {
            reference: row.reference,
            eventId: row.event_id,
            eventName: row.event_name,
            payerEmail: row.payer_email,
            payerPhone: row.payer_phone,
            amountMinor: row.amount_minor,
            currency: row.currency,
            status: row.status,
            message: row.message,
            createdAt: row.created_at
        });
    }

    for (const row of submissionRows) {
        submissions.set(row.reference, row.id);
    }
}

function sendJson(response, statusCode, data) {
    response.writeHead(statusCode, {
        'Cache-Control': 'no-store',
        'Content-Type': 'application/json; charset=utf-8',
        'X-Content-Type-Options': 'nosniff'
    });
    response.end(JSON.stringify(data));
}

function getCookies(request) {
    const cookieHeader = request.headers.cookie || '';
    return Object.fromEntries(cookieHeader.split(';').map((part) => {
        const separator = part.indexOf('=');
        if (separator < 0) {
            return ['', ''];
        }
        return [part.slice(0, separator).trim(), part.slice(separator + 1).trim()];
    }).filter(([name]) => name));
}

function getAuthenticatedUser(request) {
    const token = getCookies(request).mangodi_session;
    const session = sessions.get(token);
    if (!session || session.expiresAt <= Date.now()) {
        if (token) {
            sessions.delete(token);
        }
        throw new HttpError(401, 'Please register or sign in before entering a match room.');
    }

    const user = users.get(session.userId);
    if (!user) {
        sessions.delete(token);
        throw new HttpError(401, 'Your session has expired. Please register again.');
    }

    session.expiresAt = Date.now() + SESSION_TTL_MS;
    return user;
}

function setSessionCookie(request, response, token, maxAge) {
    const secure = request.socket.encrypted ? '; Secure' : '';
    response.setHeader(
        'Set-Cookie',
        `mangodi_session=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}${secure}`
    );
}

function startSession(request, response, user) {
    const token = crypto.randomBytes(32).toString('hex');
    sessions.set(token, {
        userId: user.id,
        expiresAt: Date.now() + SESSION_TTL_MS
    });
    setSessionCookie(request, response, token, Math.floor(SESSION_TTL_MS / 1000));
}

function removeUserFromRooms(userId) {
    for (const [roomId, room] of rooms) {
        room.members.delete(userId);
        if (room.members.size === 0) {
            rooms.delete(roomId);
        }
    }
}

function pruneRooms() {
    const now = Date.now();
    for (const [roomId, room] of rooms) {
        for (const [userId, member] of room.members) {
            if (now - member.lastSeen > ROOM_PRESENCE_TTL_MS) {
                room.members.delete(userId);
            }
        }
        if (room.members.size === 0) {
            rooms.delete(roomId);
        }
    }
}

function serializeRoom(room) {
    return {
        id: room.id,
        mode: room.mode,
        name: ROOM_MODES[room.mode].name,
        capacity: room.capacity,
        readyForPayment: room.members.size >= room.capacity,
        paymentEventId: ROOM_MODES[room.mode].paymentEventId,
        players: Array.from(room.members.values(), (member) => ({
            id: member.id,
            name: member.name,
            online: true
        })),
        messages: room.messages
    };
}

async function registerUser(request, response) {
    const body = await readJsonBody(request);
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
        throw new HttpError(400, 'Registration details must be sent as a JSON object.');
    }

    const fullName = String(body.fullName || '').trim();
    const email = validateEmail(body.email).toLowerCase();
    const phoneNumber = normalizeKenyanPhone(body.phoneNumber);
    const contact = String(body.contact || '').trim();
    const efootballName = String(body.efootballName || '').trim();
    const password = typeof body.password === 'string' ? body.password : '';

    if (!fullName || fullName.length > 80) {
        throw new HttpError(400, 'Enter a name between 1 and 80 characters.');
    }
    if (!efootballName || efootballName.length > 80 || /[\u0000-\u001f\u007f]/.test(efootballName)) {
        throw new HttpError(400, 'Enter an eFootball account name between 1 and 80 characters.');
    }
    if (!contact || contact.length > 100) {
        throw new HttpError(400, 'Enter a contact between 1 and 100 characters.');
    }
    if (password.length < 6 || password.length > 128) {
        throw new HttpError(400, 'Password must be between 6 and 128 characters.');
    }
    if (Array.from(users.values()).some((user) => user.email.toLowerCase() === email)) {
        throw new HttpError(409, 'An account with this email already exists.');
    }

    const user = {
        id: crypto.randomUUID(),
        fullName,
        email,
        phoneNumber,
        contact,
        efootballName,
        passwordSalt: crypto.randomBytes(16).toString('hex'),
        passwordHash: '',
        createdAt: new Date().toISOString()
    };
    user.passwordHash = crypto.scryptSync(password, user.passwordSalt, 64).toString('hex');
    try {
        await insertSupabaseRow('player_accounts', toUserRow(user));
    } catch (error) {
        if (error.code === '23505') {
            throw new HttpError(409, 'An account with this email already exists.');
        }
        throw error;
    }
    users.set(user.id, user);

    startSession(request, response, user);
    sendJson(response, 201, {
        user: { id: user.id, fullName: user.fullName, email: user.email }
    });
}

async function loginUser(request, response) {
    const body = await readJsonBody(request);
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
        throw new HttpError(400, 'Sign-in details must be sent as a JSON object.');
    }

    const email = validateEmail(body.email).toLowerCase();
    const password = typeof body.password === 'string' ? body.password : '';
    if (!password || password.length > 128) {
        throw new HttpError(401, 'Email or password is incorrect.');
    }

    const user = Array.from(users.values()).find((candidate) => candidate.email.toLowerCase() === email);
    const salt = user && /^[a-f0-9]{32}$/i.test(user.passwordSalt) ? user.passwordSalt : '0'.repeat(32);
    const expectedHash = user && /^[a-f0-9]{128}$/i.test(user.passwordHash)
        ? Buffer.from(user.passwordHash, 'hex')
        : Buffer.alloc(64);
    const passwordHash = crypto.scryptSync(password, salt, 64);
    if (!user || !crypto.timingSafeEqual(passwordHash, expectedHash)) {
        throw new HttpError(401, 'Email or password is incorrect.');
    }

    startSession(request, response, user);
    sendJson(response, 200, {
        user: { id: user.id, fullName: user.fullName, email: user.email }
    });
}

function getSession(request, response) {
    try {
        const user = getAuthenticatedUser(request);
        sendJson(response, 200, {
            authenticated: true,
            user: { id: user.id, fullName: user.fullName, email: user.email }
        });
    } catch (error) {
        if (!(error instanceof HttpError) || error.statusCode !== 401) {
            throw error;
        }
        sendJson(response, 200, { authenticated: false });
    }
}

function logout(request, response) {
    const token = getCookies(request).mangodi_session;
    const session = sessions.get(token);
    if (session) {
        removeUserFromRooms(session.userId);
        sessions.delete(token);
    }
    setSessionCookie(request, response, '', 0);
    sendJson(response, 200, { loggedOut: true });
}

function getRoomLobby(request, response) {
    getAuthenticatedUser(request);
    pruneRooms();
    const modes = Object.entries(ROOM_MODES).map(([id, mode]) => {
        const matchingRooms = Array.from(rooms.values()).filter((room) => room.mode === id);
        return {
            id,
            name: mode.name,
            capacity: mode.capacity,
            openRooms: matchingRooms.filter((room) => room.members.size < room.capacity).length,
            onlinePlayers: matchingRooms.reduce((count, room) => count + room.members.size, 0)
        };
    });
    sendJson(response, 200, { modes });
}

async function joinRoom(request, response) {
    const user = getAuthenticatedUser(request);
    const body = await readJsonBody(request);
    if (!body || typeof body.mode !== 'string' || !Object.hasOwn(ROOM_MODES, body.mode)) {
        throw new HttpError(400, 'Choose a valid match room.');
    }

    const previousJoin = roomJoinQueue;
    let releaseJoin;
    roomJoinQueue = new Promise((resolve) => {
        releaseJoin = resolve;
    });
    await previousJoin;
    try {
        pruneRooms();
        const existingRoom = Array.from(rooms.values()).find((room) => room.members.has(user.id));
        if (existingRoom && existingRoom.mode === body.mode) {
            existingRoom.members.get(user.id).lastSeen = Date.now();
            sendJson(response, 200, { room: serializeRoom(existingRoom) });
            return;
        }
        removeUserFromRooms(user.id);

        let room = Array.from(rooms.values()).find(
            (candidate) => candidate.mode === body.mode && candidate.members.size < candidate.capacity
        );
        if (!room) {
            room = {
                id: crypto.randomUUID(),
                mode: body.mode,
                capacity: ROOM_MODES[body.mode].capacity,
                createdAt: new Date().toISOString(),
                members: new Map(),
                messages: []
            };
            await insertSupabaseRow('match_rooms', toRoomRow(room));
            rooms.set(room.id, room);
        }

        room.members.set(user.id, {
            id: user.id,
            name: user.fullName,
            lastSeen: Date.now()
        });
        sendJson(response, 200, { room: serializeRoom(room) });
    } finally {
        releaseJoin();
    }
}

function getRoomState(request, response, url) {
    const user = getAuthenticatedUser(request);
    pruneRooms();
    const room = rooms.get(url.searchParams.get('roomId'));
    if (!room || !room.members.has(user.id)) {
        throw new HttpError(404, 'You are no longer in that match room. Join a room to continue.');
    }

    room.members.get(user.id).lastSeen = Date.now();
    sendJson(response, 200, { room: serializeRoom(room) });
}

async function postRoomMessage(request, response) {
    const user = getAuthenticatedUser(request);
    const body = await readJsonBody(request);
    const room = rooms.get(body && body.roomId);
    if (!room || !room.members.has(user.id)) {
        throw new HttpError(404, 'Join a match room before sending messages.');
    }

    const text = typeof body.message === 'string' ? body.message.trim() : '';
    if (!text || text.length > 500) {
        throw new HttpError(400, 'Messages must be between 1 and 500 characters.');
    }

    room.members.get(user.id).lastSeen = Date.now();
    const message = {
        id: crypto.randomUUID(),
        userId: user.id,
        sender: user.fullName,
        text,
        createdAt: new Date().toISOString()
    };

    await insertSupabaseRow('room_messages', toRoomMessageRow(room.id, message));
    room.messages.push(message);
    room.messages = room.messages.slice(-100);
    sendJson(response, 201, { message });
}

async function leaveRoom(request, response) {
    const user = getAuthenticatedUser(request);
    removeUserFromRooms(user.id);
    sendJson(response, 200, { left: true });
}

async function readBody(request, maxBytes = MAX_BODY_BYTES) {
    const chunks = [];
    let bytes = 0;

    for await (const chunk of request) {
        bytes += chunk.length;
        if (bytes > maxBytes) {
            throw new HttpError(413, 'Request body is too large.');
        }
        chunks.push(chunk);
    }

    return Buffer.concat(chunks);
}

async function readJsonBody(request, maxBytes = MAX_BODY_BYTES) {
    if (!request.headers['content-type']?.toLowerCase().includes('application/json')) {
        throw new HttpError(415, 'Send this request as application/json.');
    }

    const rawBody = await readBody(request, maxBytes);
    try {
        return JSON.parse(rawBody.toString('utf8'));
    } catch {
        throw new HttpError(400, 'Request body must contain valid JSON.');
    }
}

function normalizeKenyanPhone(phone) {
    const compact = String(phone || '').replace(/[\s()-]/g, '');
    let normalized = compact;

    if (/^0[17]\d{8}$/.test(compact)) {
        normalized = `+254${compact.slice(1)}`;
    } else if (/^254[17]\d{8}$/.test(compact)) {
        normalized = `+${compact}`;
    }

    if (!/^\+254[17]\d{8}$/.test(normalized)) {
        throw new HttpError(400, 'Enter a valid Kenyan mobile number, such as +254 712 345 678.');
    }

    return normalized;
}

function validateEmail(email) {
    const value = String(email || '').trim();
    if (value.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) {
        throw new HttpError(400, 'Enter a valid email address.');
    }
    return value;
}

function requirePaystackSecret() {
    if (!/^sk_(test|live)_[A-Za-z0-9]+$/.test(PAYSTACK_SECRET_KEY)) {
        throw new HttpError(503, 'Paystack payments are not configured on the server.');
    }
}

function getChargeFailureMessage(charge) {
    const detail = [charge.message, charge.gateway_response]
        .find((value) => typeof value === 'string' && value.trim() && value !== 'Charge attempted');

    return detail
        ? `Paystack reported: ${detail.slice(0, 200)}`
        : 'Payment failed or was cancelled. No entry has been confirmed.';
}

async function callPaystack(endpoint, options) {
    requirePaystackSecret();

    let response;
    try {
        response = await fetch(`https://api.paystack.co${endpoint}`, {
            ...options,
            signal: AbortSignal.timeout(20000),
            headers: {
                Authorization: `Bearer ${PAYSTACK_SECRET_KEY}`,
                'Content-Type': 'application/json',
                ...(options && options.headers)
            }
        });
    } catch (error) {
        console.error('Paystack API request failed:', error.message);
        throw new HttpError(502, 'Could not reach Paystack. Please try again.');
    }

    const responseText = await response.text();
    let payload;
    try {
        payload = JSON.parse(responseText);
    } catch {
        console.error('Paystack returned a non-JSON response:', response.status);
        throw new HttpError(502, 'Paystack returned an unexpected response.');
    }

    const hasSuccessfulPayload = payload.status === true
        && payload.data
        && typeof payload.data === 'object'
        && !Array.isArray(payload.data);
    if (!hasSuccessfulPayload) {
        const data = payload.data;
        const isFailedCharge = endpoint === '/charge'
            && data
            && typeof data === 'object'
            && data.status === 'failed'
            && typeof data.reference === 'string'
            && /^[A-Za-z0-9_-]{1,100}$/.test(data.reference);
        const failureDetails = {
            httpStatus: response.status,
            apiStatus: payload.status === true,
            dataStatus: typeof data?.status === 'string' ? data.status : null,
            hasReference: typeof data?.reference === 'string',
            dataMessage: typeof data?.message === 'string' ? data.message.slice(0, 200) : null,
            gatewayResponse: typeof data?.gateway_response === 'string' ? data.gateway_response.slice(0, 200) : null,
            message: payload.message || 'No message'
        };
        console.error(
            isFailedCharge ? 'Paystack declined the charge:' : 'Paystack API returned an unsuccessful response:',
            failureDetails
        );
        if (isFailedCharge) {
            return data;
        }
        throw new HttpError(502, 'Paystack could not process this payment request.');
    }

    if (!response.ok) {
        console.warn('Paystack returned a successful payload with a non-2xx HTTP status:', response.status);
    }

    return payload.data;
}

async function startStkPush(request, response) {
    const body = await readJsonBody(request);
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
        throw new HttpError(400, 'Payment details must be sent as a JSON object.');
    }

    if (!Object.hasOwn(PAYMENT_OPTIONS, body.eventId)) {
        throw new HttpError(400, 'Choose one of the listed events.');
    }

    const option = PAYMENT_OPTIONS[body.eventId];

    const email = validateEmail(body.email);
    const phone = normalizeKenyanPhone(body.phone);
    const amountMinor = option.amountKes * 100;
    const charge = await callPaystack('/charge', {
        method: 'POST',
        body: JSON.stringify({
            amount: amountMinor,
            currency: 'KES',
            email,
            mobile_money: {
                phone,
                provider: 'mpesa'
            },
            metadata: {
                event_id: body.eventId,
                event_name: option.name
            }
        })
    });

    if (!charge.reference || typeof charge.reference !== 'string') {
        throw new HttpError(502, 'Paystack did not return a payment reference.');
    }

    const isAlreadyFailed = ['failed', 'abandoned', 'cancelled'].includes(String(charge.status).toLowerCase());
    const failureMessage = isAlreadyFailed
        ? getChargeFailureMessage(charge)
        : '';
    const payment = {
        reference: charge.reference,
        eventId: body.eventId,
        eventName: option.name,
        payerEmail: email,
        payerPhone: phone,
        amountMinor,
        currency: 'KES',
        status: isAlreadyFailed ? 'failed' : 'pending',
        message: failureMessage,
        createdAt: new Date().toISOString()
    };
    await insertSupabaseRow('payments', toPaymentRow(payment));
    payments.set(charge.reference, payment);

    const isTestMode = PAYSTACK_SECRET_KEY.startsWith('sk_test_');
    sendJson(response, 200, {
        reference: charge.reference,
        status: isAlreadyFailed ? 'failed' : 'pending',
        testMode: isTestMode,
        displayText: isAlreadyFailed
            ? failureMessage
            : isTestMode
                ? 'Paystack accepted the test request. Test Mode simulates the payment and does not send an STK prompt to a real phone.'
            : charge.display_text || 'Check your phone for the M-PESA prompt and authorize the payment.'
    });
}

async function verifyPayment(request, response, url) {
    const reference = url.searchParams.get('reference') || '';
    if (!/^[A-Za-z0-9_-]{1,100}$/.test(reference)) {
        throw new HttpError(400, 'A valid payment reference is required.');
    }

    const payment = payments.get(reference);
    if (!payment) {
        throw new HttpError(404, 'Payment reference was not found on this server.');
    }

    if (payment.status === 'success' || payment.status === 'failed') {
        sendJson(response, 200, {
            status: payment.status,
            eventName: payment.eventName,
            message: payment.message
        });
        return;
    }

    const charge = await callPaystack(`/transaction/verify/${encodeURIComponent(reference)}`, { method: 'GET' });
    if (charge.reference !== reference) {
        throw new HttpError(502, 'Paystack returned a mismatched payment reference.');
    }

    const returnedAmount = Number(charge.amount);
    const currencyMatches = charge.currency === payment.currency;
    if (charge.status === 'success' && (!currencyMatches || returnedAmount !== payment.amountMinor)) {
        await persistPaymentStatus(payment, 'failed', 'The verified payment amount or currency did not match this event.');
    } else if (charge.status === 'success') {
        await persistPaymentStatus(payment, 'success', 'Payment confirmed.');
    } else if (['failed', 'abandoned', 'cancelled', 'reversed'].includes(String(charge.status).toLowerCase())) {
        await persistPaymentStatus(payment, 'failed', 'Payment failed or was cancelled. No entry has been confirmed.');
    }

    sendJson(response, 200, {
        status: payment.status,
        eventName: payment.eventName,
        message: payment.message
    });
}

async function sendSubmissionNotification(submissionId, payment) {
    const hasConfiguration = AFRICASTALKING_USERNAME
        && AFRICASTALKING_API_KEY
        && ADMIN_NOTIFICATION_PHONE;
    if (!hasConfiguration) {
        return {
            status: 'not_configured',
            message: 'SMS notification is not configured; your submission remains saved in Supabase.'
        };
    }

    let recipient;
    try {
        recipient = normalizeKenyanPhone(ADMIN_NOTIFICATION_PHONE);
    } catch (error) {
        return {
            status: 'misconfigured',
            message: 'The SMS alert recipient is invalid; your submission remains saved in Supabase.'
        };
    }

    const parameters = new URLSearchParams({
        username: AFRICASTALKING_USERNAME,
        to: recipient,
        message: `manGodi: New win-proof submission for ${payment.eventName}. Review Supabase win_submissions. ID: ${submissionId.slice(0, 12)}`
    });
    if (AFRICASTALKING_SENDER_ID) {
        parameters.set('from', AFRICASTALKING_SENDER_ID);
    }

    let providerResponse;
    try {
        providerResponse = await fetch('https://api.africastalking.com/version1/messaging', {
            method: 'POST',
            headers: {
                Accept: 'application/json',
                'Content-Type': 'application/x-www-form-urlencoded',
                apiKey: AFRICASTALKING_API_KEY
            },
            body: parameters,
            signal: AbortSignal.timeout(15000)
        });
    } catch (error) {
        console.error('Africa\'s Talking SMS request failed:', error.message);
        return {
            status: 'failed',
            message: 'The SMS alert could not be sent; your submission remains saved in Supabase.'
        };
    }

    let result;
    try {
        result = await providerResponse.json();
    } catch (error) {
        return {
            status: 'failed',
            message: 'The SMS provider returned an invalid response; your submission remains saved in Supabase.'
        };
    }

    const recipients = result && result.SMSMessageData && result.SMSMessageData.Recipients;
    const accepted = providerResponse.ok
        && Array.isArray(recipients)
        && recipients.some((entry) => entry
            && (entry.status === 'Success' || Number(entry.statusCode) === 101));
    if (!accepted) {
        console.warn('Africa\'s Talking did not accept the proof-submission SMS alert. HTTP status:', providerResponse.status);
        return {
            status: 'failed',
            message: 'The SMS provider did not accept the alert; your submission remains saved in Supabase.'
        };
    }

    return {
        status: 'sent',
        message: 'The SMS alert was accepted by Africa\'s Talking.'
    };
}

async function submitWinProof(request, response) {
    const body = await readJsonBody(request, MAX_PROOF_BODY_BYTES);
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
        throw new HttpError(400, 'Submission details must be sent as a JSON object.');
    }

    const reference = body.reference;
    if (typeof reference !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(reference)) {
        throw new HttpError(400, 'A valid payment reference is required.');
    }

    const payment = payments.get(reference);
    if (!payment || payment.status !== 'success') {
        throw new HttpError(403, 'A verified successful entry payment is required before submitting win proof.');
    }
    if (submissions.has(reference) || submissionsInProgress.has(reference)) {
        throw new HttpError(409, 'Win proof has already been submitted for this paid entry.');
    }

    if (typeof body.mpesaName !== 'string') {
        throw new HttpError(400, 'Enter the M-PESA account name.');
    }
    const mpesaName = body.mpesaName.trim();
    if (mpesaName.length < 2 || mpesaName.length > 100 || /[\u0000-\u001f\u007f]/.test(mpesaName)) {
        throw new HttpError(400, 'Enter a valid M-PESA account name.');
    }

    if (typeof body.efootballName !== 'string') {
        throw new HttpError(400, 'Enter your eFootball account name.');
    }
    const efootballName = body.efootballName.trim();
    if (!efootballName || efootballName.length > 80 || /[\u0000-\u001f\u007f]/.test(efootballName)) {
        throw new HttpError(400, 'Enter a valid eFootball account name.');
    }

    const mpesaPhone = normalizeKenyanPhone(body.mpesaPhone);
    const screenshot = body.screenshot;
    if (!screenshot || typeof screenshot !== 'object' || Array.isArray(screenshot)) {
        throw new HttpError(400, 'Upload a screenshot of your win.');
    }

    const mimeType = screenshot.mimeType;
    const base64 = screenshot.base64;
    const maximumBase64Length = Math.ceil(MAX_SCREENSHOT_BYTES / 3) * 4;
    if (typeof base64 !== 'string'
        || base64.length === 0
        || base64.length > maximumBase64Length
        || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(base64)) {
        throw new HttpError(400, 'Upload a valid screenshot no larger than 4 MB.');
    }

    const screenshotBuffer = Buffer.from(base64, 'base64');
    if (screenshotBuffer.length === 0
        || screenshotBuffer.length > MAX_SCREENSHOT_BYTES
        || screenshotBuffer.toString('base64') !== base64) {
        throw new HttpError(400, 'Upload a valid screenshot no larger than 4 MB.');
    }

    const isPng = mimeType === 'image/png'
        && screenshotBuffer.length >= 8
        && screenshotBuffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    const isJpeg = mimeType === 'image/jpeg'
        && screenshotBuffer.length >= 3
        && screenshotBuffer[0] === 0xff
        && screenshotBuffer[1] === 0xd8
        && screenshotBuffer[2] === 0xff;
    const isWebp = mimeType === 'image/webp'
        && screenshotBuffer.length >= 12
        && screenshotBuffer.toString('ascii', 0, 4) === 'RIFF'
        && screenshotBuffer.toString('ascii', 8, 12) === 'WEBP';
    const extension = isPng ? 'png' : isJpeg ? 'jpg' : isWebp ? 'webp' : '';
    if (!extension) {
        throw new HttpError(400, 'Screenshot must be a PNG, JPG, or WebP image.');
    }

    const submissionId = crypto.createHash('sha256').update(reference).digest('hex');
    if (submissions.has(reference) || submissionsInProgress.has(reference)) {
        throw new HttpError(409, 'Win proof has already been submitted for this paid entry.');
    }
    const screenshotPath = `${submissionId}/win-proof.${extension}`;
    submissionsInProgress.add(reference);

    let screenshotUploaded = false;
    try {
        await uploadSupabaseObject(screenshotPath, screenshotBuffer, mimeType);
        screenshotUploaded = true;
        const submission = {
            id: submissionId,
            reference,
            eventId: payment.eventId,
            eventName: payment.eventName,
            mpesaName,
            mpesaPhone,
            efootballName,
            screenshotPath,
            screenshotMimeType: mimeType,
            screenshotSizeBytes: screenshotBuffer.length,
            submittedAt: new Date().toISOString()
        };
        await insertSupabaseRow('win_submissions', toSubmissionRow(submission));
        submissions.set(reference, submissionId);
    } catch (error) {
        if (screenshotUploaded) {
            try {
                await deleteSupabaseObject(screenshotPath);
            } catch (cleanupError) {
                console.error('Could not remove an unrecorded screenshot from Supabase:', cleanupError.message);
            }
        }
        if (error.code === '23505' || error.status === 409) {
            throw new HttpError(409, 'Win proof has already been submitted for this paid entry.');
        }
        throw error;
    } finally {
        submissionsInProgress.delete(reference);
    }

    const notification = await sendSubmissionNotification(submissionId, payment);
    sendJson(response, 201, {
        message: 'Your verification request was submitted successfully. Verification is pending; please wait for review. Any approved payment will be processed after verification.',
        notificationStatus: notification.status,
        notificationMessage: notification.message
    });
}

function verifyWebhookSignature(rawBody, signature) {
    if (!signature || !/^[a-f0-9]{128}$/i.test(signature)) {
        return false;
    }

    const expected = crypto.createHmac('sha512', PAYSTACK_SECRET_KEY).update(rawBody).digest();
    const supplied = Buffer.from(signature, 'hex');
    return supplied.length === expected.length && crypto.timingSafeEqual(supplied, expected);
}

async function handlePaystackWebhook(request, response) {
    requirePaystackSecret();
    const rawBody = await readBody(request);
    if (!verifyWebhookSignature(rawBody, request.headers['x-paystack-signature'])) {
        throw new HttpError(401, 'Invalid Paystack webhook signature.');
    }

    let event;
    try {
        event = JSON.parse(rawBody.toString('utf8'));
    } catch {
        throw new HttpError(400, 'Webhook body must contain valid JSON.');
    }

    const charge = event.data || {};
    const payment = payments.get(charge.reference);
    if (payment && ['charge.success', 'charge.failed'].includes(event.event)) {
        if (event.event === 'charge.success') {
            const validPayment = charge.status === 'success'
                && charge.currency === payment.currency
                && Number(charge.amount) === payment.amountMinor;
            await persistPaymentStatus(
                payment,
                validPayment ? 'success' : 'failed',
                validPayment
                    ? 'Payment confirmed.'
                    : 'The verified payment amount or currency did not match this event.'
            );
        } else {
            await persistPaymentStatus(
                payment,
                'failed',
                'Payment failed or was cancelled. No entry has been confirmed.'
            );
        }
    } else if (!payment) {
        console.warn('Paystack webhook received an unknown reference:', charge.reference || 'missing reference');
    }

    sendJson(response, 200, { received: true });
}

async function serveStaticFile(request, response, pathname) {
    let decodedPath;
    try {
        decodedPath = decodeURIComponent(pathname);
    } catch {
        throw new HttpError(400, 'Invalid URL path.');
    }

    const relativePath = decodedPath === '/' ? 'HTML/Landing.html' : decodedPath.slice(1);
    const targetPath = path.resolve(ROOT, relativePath);
    const relativeTarget = path.relative(ROOT, targetPath);
    const allowedRoot = ['HTML', 'CSS', 'JS'].some((directory) => {
        const directoryPath = path.join(ROOT, directory);
        return targetPath === directoryPath || targetPath.startsWith(`${directoryPath}${path.sep}`);
    });

    if (!allowedRoot || relativeTarget.startsWith('..') || path.isAbsolute(relativeTarget)) {
        throw new HttpError(404, 'Page not found.');
    }

    let fileStats;
    try {
        fileStats = await fs.promises.stat(targetPath);
    } catch (error) {
        if (error.code === 'ENOENT') {
            throw new HttpError(404, 'Page not found.');
        }
        throw error;
    }

    if (!fileStats.isFile()) {
        throw new HttpError(404, 'Page not found.');
    }

    const contentType = MIME_TYPES[path.extname(targetPath).toLowerCase()];
    if (!contentType) {
        throw new HttpError(404, 'File type is not served.');
    }

    const contents = await fs.promises.readFile(targetPath);
    response.writeHead(200, {
        'Cache-Control': 'no-store',
        'Content-Length': contents.length,
        'Content-Type': contentType,
        'X-Content-Type-Options': 'nosniff'
    });
    response.end(contents);
}

async function handleRequest(request, response) {
    const url = new URL(request.url, 'http://localhost');

    try {
        if (request.method === 'POST' && url.pathname === '/api/auth/register') {
            await registerUser(request, response);
            return;
        }
        if (request.method === 'POST' && url.pathname === '/api/auth/login') {
            await loginUser(request, response);
            return;
        }
        if (request.method === 'GET' && url.pathname === '/api/auth/session') {
            getSession(request, response);
            return;
        }
        if (request.method === 'POST' && url.pathname === '/api/auth/logout') {
            logout(request, response);
            return;
        }
        if (request.method === 'GET' && url.pathname === '/api/rooms/lobby') {
            getRoomLobby(request, response);
            return;
        }
        if (request.method === 'POST' && url.pathname === '/api/rooms/join') {
            await joinRoom(request, response);
            return;
        }
        if (request.method === 'GET' && url.pathname === '/api/rooms/state') {
            getRoomState(request, response, url);
            return;
        }
        if (request.method === 'POST' && url.pathname === '/api/rooms/message') {
            await postRoomMessage(request, response);
            return;
        }
        if (request.method === 'POST' && url.pathname === '/api/rooms/leave') {
            await leaveRoom(request, response);
            return;
        }
        if (request.method === 'POST' && url.pathname === '/api/payments/mpesa/stk-push') {
            await startStkPush(request, response);
            return;
        }
        if (request.method === 'GET' && url.pathname === '/api/payments/mpesa/verify') {
            await verifyPayment(request, response, url);
            return;
        }
        if (request.method === 'POST' && url.pathname === '/api/entries/submit') {
            await submitWinProof(request, response);
            return;
        }
        if (request.method === 'POST' && url.pathname === '/api/paystack/webhook') {
            await handlePaystackWebhook(request, response);
            return;
        }
        if (request.method === 'GET' || request.method === 'HEAD') {
            await serveStaticFile(request, response, url.pathname);
            return;
        }

        throw new HttpError(405, 'Method not allowed.');
    } catch (error) {
        if (response.headersSent) {
            response.destroy(error);
            return;
        }

        if (!(error instanceof HttpError)) {
            console.error('Request failed:', error);
        }
        sendJson(response, error.statusCode || 500, {
            error: error.statusCode ? error.message : 'An unexpected server error occurred.'
        });
    }
}

if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) {
    throw new Error('PORT must be a valid TCP port number.');
}

const server = http.createServer(handleRequest);
initializeSupabaseData()
    .then(() => {
        server.listen(PORT, '0.0.0.0', () => {
            console.log(`manGodi site and payment API listening on port ${PORT}.`);
        });
    })
    .catch((error) => {
        console.error('Could not initialize Supabase data storage:', error.message);
        process.exitCode = 1;
    });
