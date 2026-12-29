const accountName = document.getElementById('accountName');
const logoutButton = document.getElementById('logoutButton');
const pageStatus = document.getElementById('pageStatus');
const roomOptions = Array.from(document.querySelectorAll('.room-option'));
const roomAvailability = document.querySelectorAll('[data-room-availability]');
const roomPanel = document.getElementById('roomPanel');
const roomTitle = document.getElementById('roomTitle');
const roomCount = document.getElementById('roomCount');
const playerList = document.getElementById('playerList');
const messageList = document.getElementById('messageList');
const chatForm = document.getElementById('chatForm');
const chatMessage = document.getElementById('chatMessage');
const sendMessageButton = document.getElementById('sendMessageButton');
const leaveRoomButton = document.getElementById('leaveRoomButton');
const paymentReadyNote = document.getElementById('paymentReadyNote');
const continueToPaymentButton = document.getElementById('continueToPaymentButton');

let currentUser = null;
let currentRoomId = null;
let currentPaymentEventId = null;
let roomPollTimer = null;
let lobbyPollTimer = null;

function showStatus(message) {
    pageStatus.textContent = message;
    pageStatus.hidden = !message;
}

async function requestJson(url, options = {}) {
    const response = await fetch(url, {
        ...options,
        headers: {
            Accept: 'application/json',
            ...(options.body ? { 'Content-Type': 'application/json' } : {}),
            ...options.headers
        }
    });

    let result;
    try {
        result = await response.json();
    } catch {
        throw new Error('The server returned an unexpected response.');
    }

    if (response.status === 401) {
        window.location.assign('Registration.html');
        throw new Error('Your session has ended. Please register to enter a room.');
    }
    if (!response.ok) {
        throw new Error(result.error || 'The request could not be completed.');
    }
    return result;
}

function renderLobby(modes) {
    for (const mode of modes) {
        const label = document.querySelector(`[data-room-availability="${mode.id}"]`);
        if (!label) {
            continue;
        }
        const players = `${mode.onlinePlayers} online`;
        const rooms = mode.openRooms === 1 ? '1 room has space' : `${mode.openRooms} rooms have space`;
        label.textContent = mode.openRooms > 0 ? `${players} · ${rooms}` : `${players} · join to open a room`;
    }
}

async function refreshLobby() {
    const result = await requestJson('/api/rooms/lobby');
    renderLobby(result.modes);
}

function renderPlayers(players) {
    playerList.replaceChildren();
    for (const player of players) {
        const item = document.createElement('li');
        const dot = document.createElement('span');
        dot.className = 'online-dot';
        dot.setAttribute('aria-hidden', 'true');
        const name = document.createElement('span');
        name.textContent = player.name;
        item.append(dot, name);

        if (player.id === currentUser.id) {
            const youTag = document.createElement('span');
            youTag.className = 'you-tag';
            youTag.textContent = 'You';
            item.append(youTag);
        }
        playerList.append(item);
    }
}

function renderMessages(messages) {
    const shouldScroll = messageList.scrollHeight - messageList.scrollTop - messageList.clientHeight < 60;
    messageList.replaceChildren();

    if (messages.length === 0) {
        const empty = document.createElement('li');
        empty.className = 'empty-chat';
        empty.textContent = 'No messages yet. Say hello to the room.';
        messageList.append(empty);
        return;
    }

    for (const message of messages) {
        const item = document.createElement('li');
        item.className = 'message-item';
        if (message.userId === currentUser.id) {
            item.classList.add('own-message');
        }

        const meta = document.createElement('div');
        meta.className = 'message-meta';
        const sender = document.createElement('strong');
        sender.textContent = message.sender;
        const time = document.createElement('time');
        time.className = 'message-time';
        const date = new Date(message.createdAt);
        time.dateTime = message.createdAt;
        time.textContent = Number.isNaN(date.getTime())
            ? ''
            : date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        meta.append(sender, time);

        const text = document.createElement('p');
        text.className = 'message-text';
        text.textContent = message.text;
        item.append(meta, text);
        messageList.append(item);
    }

    if (shouldScroll) {
        messageList.scrollTop = messageList.scrollHeight;
    }
}

function renderRoom(room) {
    roomTitle.textContent = room.name;
    roomCount.textContent = `${room.players.length} of ${room.capacity} players online`;
    renderPlayers(room.players);
    renderMessages(room.messages);
    roomPanel.hidden = false;
    currentPaymentEventId = room.paymentEventId;
    continueToPaymentButton.disabled = !room.readyForPayment || !currentPaymentEventId;
    paymentReadyNote.textContent = room.readyForPayment
        ? 'All players are here. Agree in chat, then each player can continue to the payment plans.'
        : `Waiting for more players (${room.players.length} of ${room.capacity}) before payment plans open.`;
}

async function refreshRoom() {
    if (!currentRoomId) {
        return;
    }
    const result = await requestJson(`/api/rooms/state?roomId=${encodeURIComponent(currentRoomId)}`);
    renderRoom(result.room);
    await refreshLobby();
}

async function joinRoom(mode) {
    roomOptions.forEach((button) => {
        button.disabled = true;
    });
    showStatus('');

    try {
        const result = await requestJson('/api/rooms/join', {
            method: 'POST',
            body: JSON.stringify({ mode })
        });
        currentRoomId = result.room.id;
        renderRoom(result.room);
        await refreshLobby();
        if (roomPollTimer) {
            window.clearInterval(roomPollTimer);
        }
        roomPollTimer = window.setInterval(() => {
            refreshRoom().catch((error) => showStatus(error.message));
        }, 2500);
    } catch (error) {
        showStatus(error.message);
    } finally {
        roomOptions.forEach((button) => {
            button.disabled = false;
        });
    }
}

async function leaveRoom() {
    try {
        await requestJson('/api/rooms/leave', { method: 'POST' });
        currentRoomId = null;
        roomPanel.hidden = true;
        showStatus('You left the match room. Choose another room whenever you are ready.');
        if (roomPollTimer) {
            window.clearInterval(roomPollTimer);
            roomPollTimer = null;
        }
        await refreshLobby();
    } catch (error) {
        showStatus(error.message);
    }
}

roomOptions.forEach((button) => {
    button.addEventListener('click', () => joinRoom(button.dataset.roomMode));
});

leaveRoomButton.addEventListener('click', leaveRoom);

continueToPaymentButton.addEventListener('click', () => {
    if (!currentRoomId || !currentPaymentEventId || continueToPaymentButton.disabled) {
        return;
    }

    const query = new URLSearchParams({
        event: currentPaymentEventId,
        roomId: currentRoomId
    });
    window.location.assign(`Tournaments.html?${query}`);
});

chatForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const message = chatMessage.value.trim();
    if (!message || !currentRoomId) {
        return;
    }

    sendMessageButton.disabled = true;
    try {
        await requestJson('/api/rooms/message', {
            method: 'POST',
            body: JSON.stringify({ roomId: currentRoomId, message })
        });
        chatMessage.value = '';
        await refreshRoom();
        chatMessage.focus();
    } catch (error) {
        showStatus(error.message);
    } finally {
        sendMessageButton.disabled = false;
    }
});

logoutButton.addEventListener('click', async () => {
    logoutButton.disabled = true;
    try {
        await requestJson('/api/auth/logout', { method: 'POST' });
        window.location.assign('Registration.html');
    } catch (error) {
        showStatus(error.message);
        logoutButton.disabled = false;
    }
});

async function startMatchRoom() {
    try {
        const session = await requestJson('/api/auth/session');
        if (!session.authenticated) {
            window.location.assign('Registration.html');
            return;
        }
        currentUser = session.user;
        accountName.textContent = currentUser.fullName;
        await refreshLobby();
        lobbyPollTimer = window.setInterval(() => {
            refreshLobby().catch((error) => showStatus(error.message));
        }, 5000);
    } catch (error) {
        showStatus(error.message);
    }
}

startMatchRoom();
