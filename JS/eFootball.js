const PAYMENT_REFERENCE_STORAGE_PREFIX = 'mangodiPaidPaymentReference:';
const LAST_PAID_PAYMENT_REFERENCE_KEY = 'mangodiLastPaidPaymentReference';
const paymentReference = new URLSearchParams(window.location.search).get('reference')
    || window.localStorage.getItem(LAST_PAID_PAYMENT_REFERENCE_KEY)
    || '';
const proofAccessStatus = document.getElementById('proofAccessStatus');
const proofPanel = document.getElementById('proofPanel');
const proofForm = document.getElementById('proofForm');
const screenshotInput = document.getElementById('winScreenshot');
const screenshotFileName = document.getElementById('screenshotFileName');
const payoutPhoneInput = document.getElementById('payoutPhone');
const payoutNameInput = document.getElementById('payoutName');
const efootballAccountNameInput = document.getElementById('efootballAccountName');
const submitProofButton = document.getElementById('submitProofButton');
const proofSubmissionStatus = document.getElementById('proofSubmissionStatus');
const proofResultDialog = document.getElementById('proofResultDialog');
const proofResultMessage = document.getElementById('proofResultMessage');
const closeProofResultDialog = document.getElementById('closeProofResultDialog');
const MAX_SCREENSHOT_BYTES = 4 * 1024 * 1024;
const ALLOWED_SCREENSHOT_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);

screenshotInput.addEventListener('change', () => {
    const screenshot = screenshotInput.files[0];
    screenshotFileName.textContent = screenshot ? screenshot.name : 'No screenshot selected.';
});

closeProofResultDialog.addEventListener('click', () => {
    proofResultDialog.close();
});

function showStatus(element, message, state) {
    element.textContent = message;
    element.dataset.state = state;
    element.hidden = false;
}

async function readApiResponse(response) {
    const result = await response.json();
    if (!response.ok) {
        throw new Error(result.error || 'The request could not be completed.');
    }
    return result;
}

function readScreenshotAsBase64(file) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.addEventListener('load', () => {
            if (typeof reader.result !== 'string') {
                reject(new Error('Could not read the screenshot file.'));
                return;
            }

            const separator = reader.result.indexOf(',');
            if (separator < 0) {
                reject(new Error('Could not read the screenshot file.'));
                return;
            }
            resolve(reader.result.slice(separator + 1));
        });
        reader.addEventListener('error', () => reject(new Error('Could not read the screenshot file.')));
        reader.readAsDataURL(file);
    });
}

async function unlockProofForm() {
    if (!/^[A-Za-z0-9_-]{1,100}$/.test(paymentReference)) {
        showStatus(proofAccessStatus, 'Open this page using Continue after your payment has been confirmed.', 'error');
        return;
    }

    try {
        const response = await fetch(`/api/payments/mpesa/verify?reference=${encodeURIComponent(paymentReference)}`, {
            headers: { Accept: 'application/json' }
        });
        const result = await readApiResponse(response);
        if (result.status !== 'success') {
            showStatus(proofAccessStatus, 'A verified successful entry payment is required before submitting win proof.', 'error');
            return;
        }

        proofAccessStatus.hidden = true;
        proofPanel.hidden = false;
    } catch (error) {
        showStatus(proofAccessStatus, error.message, 'error');
    }
}

proofForm.addEventListener('submit', async (event) => {
    event.preventDefault();

    const screenshot = screenshotInput.files[0];
    if (!screenshot) {
        showStatus(proofSubmissionStatus, 'Choose a screenshot file to upload.', 'error');
        return;
    }
    if (screenshot.size > MAX_SCREENSHOT_BYTES) {
        showStatus(proofSubmissionStatus, 'The screenshot must be 4 MB or smaller.', 'error');
        return;
    }
    if (!ALLOWED_SCREENSHOT_TYPES.has(screenshot.type)) {
        showStatus(proofSubmissionStatus, 'Upload a PNG, JPG, or WebP screenshot.', 'error');
        return;
    }

    submitProofButton.disabled = true;
    showStatus(proofSubmissionStatus, 'Submitting your screenshot and M-PESA details securely…', 'pending');

    try {
        const base64 = await readScreenshotAsBase64(screenshot);
        const response = await fetch('/api/entries/submit', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({
                reference: paymentReference,
                mpesaPhone: payoutPhoneInput.value.trim(),
                mpesaName: payoutNameInput.value.trim(),
                efootballName: efootballAccountNameInput.value.trim(),
                screenshot: {
                    mimeType: screenshot.type,
                    base64
                }
            })
        });
        const result = await readApiResponse(response);
        proofForm.hidden = true;
        for (const eventId of ['friendly', 'four_team', 'eight_team']) {
            const storageKey = `${PAYMENT_REFERENCE_STORAGE_PREFIX}${eventId}`;
            if (window.localStorage.getItem(storageKey) === paymentReference) {
                window.localStorage.removeItem(storageKey);
            }
        }
        if (window.localStorage.getItem(LAST_PAID_PAYMENT_REFERENCE_KEY) === paymentReference) {
            window.localStorage.removeItem(LAST_PAID_PAYMENT_REFERENCE_KEY);
        }
        const status = result.notificationStatus === 'sent' ? 'success' : 'warning';
        const submissionMessage = 'Your verification request was submitted successfully. Verification is pending; please wait for review. Any approved payment will be processed after verification.';
        const notificationMessage = result.notificationMessage
            || (result.notificationStatus === 'sent'
                ? 'The organizer SMS alert was accepted by the provider.'
                : 'The organizer SMS alert could not be confirmed; your submission remains saved in Supabase.');
        const messages = [
            submissionMessage,
            notificationMessage
        ];
        const confirmation = messages.join(' ');
        showStatus(proofSubmissionStatus, confirmation, status);
        proofResultMessage.textContent = confirmation;
        proofResultDialog.showModal();
    } catch (error) {
        showStatus(proofSubmissionStatus, error.message || 'Could not submit your win proof.', 'error');
    } finally {
        submitProofButton.disabled = false;
    }
});

unlockProofForm();
