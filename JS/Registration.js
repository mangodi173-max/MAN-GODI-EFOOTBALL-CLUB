const registrationForm = document.getElementById('registrationForm');
const registrationStatus = document.getElementById('registrationStatus');
const submitButton = registrationForm.querySelector('.submit-btn');
const loginForm = document.getElementById('loginForm');
const loginStatus = document.getElementById('loginStatus');
const loginSubmitButton = loginForm.querySelector('.submit-btn');
const pageSubtitle = document.getElementById('pageSubtitle');
const pageTitle = document.getElementById('pageTitle');
const pageDescription = document.getElementById('pageDescription');
const registerSwitch = document.getElementById('registerSwitch');
const loginSwitch = document.getElementById('loginSwitch');
const jwt = require ('jsonwebtoken');
const token =jwt.sign({
    id:user.id, phone:user.phone
},
const token = localStorage.getItem('mangodi_token');
if(token){
    const res = await fetch('/api/me',{
        headers:{Authorization: 'Bearer' + token}
    });
    const data = await res.json();
    if(data.loggedIn){
        showDashboard(data.user);
    }
}
process.env.JWT_SECRET || 'mangodi_secret-change-this',
                      {expiresIn:'30d'}

app.get('/api/me' ,(req ,res) =>{
    const token = req.headers.authorization?.replace('Bearer','');
    if (!token) return res.json({loggedIn: false});

    try{
        const decode =jwt.verify(token,process.env.JWT_SECRET || 'mangodi-secret-change-this');
        res.json({loggedIn: true, user :decode});
    }catch (e){
        res.json({loggedIn :false});
    }
})

function setAuthMode(mode) {
    const isLogin = mode === 'login';
    registrationForm.hidden = isLogin;
    loginForm.hidden = !isLogin;
    registerSwitch.hidden = isLogin;
    loginSwitch.hidden = !isLogin;
    pageSubtitle.textContent = isLogin ? 'Welcome back to the club' : 'Season 2026 / 2027 Trials';
    pageTitle.textContent = isLogin ? 'PLAYER SIGN IN' : 'PLAYER REGISTRATION';
    pageDescription.textContent = isLogin
        ? 'Sign in to find your match room and chat with online players.'
        : 'Join manGodi eFootball Club and compete at the highest level.';
    registrationStatus.hidden = true;
    loginStatus.hidden = true;
}

document.getElementById('showLoginButton').addEventListener('click', () => setAuthMode('login'));
document.getElementById('showRegistrationButton').addEventListener('click', () => setAuthMode('register'));

function setError(inputId, errorId, isInvalid, customMessage = null) {
    const inputEl = document.getElementById(inputId);
    const errorEl = document.getElementById(errorId);

    if (!inputEl || !errorEl) {
        return;
    }

    if (isInvalid) {
        inputEl.classList.add('invalid');
        inputEl.setAttribute('aria-invalid', 'true');
        if (customMessage) {
            errorEl.textContent = customMessage;
        }
        errorEl.classList.add('visible');
    } else {
        inputEl.classList.remove('invalid');
        inputEl.removeAttribute('aria-invalid');
        errorEl.classList.remove('visible');
    }
}

function isValidEmail(email) {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function getAuthEndpoint(path) {
    const isLocalHost = ['localhost', '127.0.0.1'].includes(window.location.hostname);
    if (window.location.protocol === 'file:') {
        throw new Error('Open the registration page through the Mangodi Node server, not as a local file.');
    }
    if (isLocalHost && window.location.port !== '3000') {
        throw new Error('Registration and sign in require the Mangodi server. Open http://localhost:3000/HTML/Registration.html instead of a static preview.');
    }
    return path;
}

async function readAuthResponse(response, action) {
    const responseText = await response.text();
    let result;
    try {
        result = JSON.parse(responseText);
    } catch {
        if (response.status === 403 || responseText.trim().toLowerCase() === 'forbidden') {
            throw new Error(`This host refused the ${action} request (HTTP 403). Open http://localhost:3000/HTML/Registration.html and make sure the Mangodi server is running; do not use a static preview.`);
        }
        throw new Error(`The ${action} server returned an invalid response (HTTP ${response.status}). Open the registration page through the Mangodi server and try again.`);
    }

    if (!response.ok) {
        throw new Error(result.error || `${action} could not be completed.`);
    }
    return result;
}

registrationForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    registrationStatus.hidden = true;

    const fullName = document.getElementById('fullName').value.trim();
    const email = document.getElementById('email').value.trim();
    const contact = document.getElementById('contact').value.trim();
    const password = document.getElementById('password').value;
    const confirmPassword = document.getElementById('confirmPassword').value;
    const agreeRules = document.getElementById('agreeRules').checked;

    let isValid = true;

    if (!fullName) {
        setError('fullName', 'fullNameError', true);
        isValid = false;
    } else {
        setError('fullName', 'fullNameError', false);
    }

    if (!email || !isValidEmail(email)) {
        setError('email', 'emailError', true);
        isValid = false;
    } else {
        setError('email', 'emailError', false);
    }

    if (!contact) {
        setError('contact', 'contactError', true);
        isValid = false;
    } else {
        setError('contact', 'contactError', false);
    }

    if (password.length < 6) {
        setError('password', 'passwordError', true);
        isValid = false;
    } else {
        setError('password', 'passwordError', false);
    }

    if (!confirmPassword || confirmPassword !== password) {
        setError('confirmPassword', 'confirmPasswordError', true);
        isValid = false;
    } else {
        setError('confirmPassword', 'confirmPasswordError', false);
    }

    if (!agreeRules) {
        setError('agreeRules', 'agreeRulesError', true);
        isValid = false;
    } else {
        setError('agreeRules', 'agreeRulesError', false);
    }

    if (!isValid) {
        return;
    }

    submitButton.disabled = true;
    submitButton.textContent = 'CREATING ACCOUNT...';

    try {
        const response = await fetch(getAuthEndpoint('/api/auth/register'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({ fullName, email, contact, password })
        });
        await readAuthResponse(response, 'Registration');

        window.location.assign('MatchRoom.html');
    } catch (error) {
        registrationStatus.textContent = error instanceof TypeError
            ? 'Cannot reach the registration server. Make sure the Mangodi site is running and try again.'
            : error.message;
        registrationStatus.hidden = false;
        submitButton.disabled = false;
        submitButton.textContent = 'CREATE ACCOUNT & ENTER MATCH ROOMS';
    }
});

loginForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    loginStatus.hidden = true;
    const email = document.getElementById('loginEmail').value.trim();
    const password = document.getElementById('loginPassword').value;
    if (!isValidEmail(email) || !password) {
        loginStatus.textContent = 'Enter a valid email address and password.';
        loginStatus.hidden = false;
        return;
    }

    loginSubmitButton.disabled = true;
    loginSubmitButton.textContent = 'SIGNING IN...';
    try {
        const response = await fetch(getAuthEndpoint('/api/auth/login'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({ email, password })
        });
        await readAuthResponse(response, 'Sign in');
        window.location.assign('MatchRoom.html');
    } catch (error) {
        loginStatus.textContent = error instanceof TypeError
            ? 'Cannot reach the registration server. Make sure the Mangodi site is running and try again.'
            : error.message;
        loginStatus.hidden = false;
        loginSubmitButton.disabled = false;
        loginSubmitButton.textContent = 'SIGN IN & ENTER MATCH ROOMS';
    }

    localStorage.setItem('mangodi_token',data.token);
    localStorage.setItem('mangodi_user',JSON.stringify(data.user))
});
