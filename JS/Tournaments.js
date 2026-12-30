const chooseEventButtons = document.querySelectorAll('.choose-event');
const checkoutPanel = document.getElementById('checkoutPanel');
const selectedEventSummary = document.getElementById('selectedEventSummary');
const paymentForm = document.getElementById('paymentForm');
const payerEmail = document.getElementById('payerEmail');
const payerPhone = document.getElementById('payerPhone');
const payNowButton = document.getElementById('payNowBtn');
const paymentStatus = document.getElementById('paymentStatus');
const continueButton = document.getElementById('continueButton');
const paymentSpinner = document.getElementById('paymentSpinner');
const stopWaitingButton = document.getElementById('stopWaitingBtn');
const checkStatusButton = document.getElementById('checkStatusBtn');
const eventsTitle = document.getElementById('eventsTitle');
const eventsDescription = document.getElementById('eventsDescription');
const PAYMENT_REFERENCE_STORAGE_PREFIX = 'mangodiPaidPaymentReference:';
const LAST_PAID_PAYMENT_REFERENCE_KEY = 'mangodiLastPaidPaymentReference';

function getPaymentReferenceStorageKey(eventId) {
    return `${PAYMENT_REFERENCE_STORAGE_PREFIX}${eventId}`;
}

let selectedEvent = null;
let activeReference = null;
let isCheckingStatus = false;
let paymentIsPending = false;
let activeTestMode = false;

const pageParams = new URLSearchParams(window.location.search);
const matchedRoomId = pageParams.get('roomId');
const requestedEventId = pageParams.get('event');

function getFetchErrorMessage(error) {
    if (window.location.protocol === 'file:') {
        return 'This page was opened directly from a file. Open the checkout at http://localhost:3000/HTML/Tournaments.html so it can connect to the payment server.';
    }

    if (error instanceof TypeError) {
        return 'Cannot reach the local payment server. Make sure it is running, then reopen http://localhost:3000/HTML/Tournaments.html.';
    }

    return error.message || 'The payment request could not be completed.';
}

function showPaymentStatus(message, state) {
    paymentStatus.textContent = message;
    paymentStatus.dataset.state = state;
    paymentStatus.hidden = false;
}

function setWaiting(isWaiting) {
    paymentSpinner.hidden = !isWaiting;
    stopWaitingButton.hidden = !isWaiting;
    payNowButton.disabled = isWaiting || paymentIsPending;
    chooseEventButtons.forEach((button) => {
        button.disabled = paymentIsPending;
    });
}

function wait(milliseconds) {
    return new Promise((resolve) => window.setTimeout(resolve, milliseconds));
}

async function readApiResponse(response) {
    const result = await response.json();
    if (!response.ok) {
        throw new Error(result.error || 'The payment request could not be completed.');
    }
    return result;
}

function selectEvent(button) {
    chooseEventButtons.forEach((otherButton) => {
        const isSelected = otherButton === button;
        otherButton.setAttribute('aria-pressed', String(isSelected));
        otherButton.closest('.event-card').classList.toggle('selected', isSelected);
    });

    selectedEvent = {
        id: button.dataset.eventId,
        name: button.dataset.event,
        price: button.dataset.price
    };
    selectedEventSummary.textContent = `${selectedEvent.name} — KSh ${selectedEvent.price}`;
    checkoutPanel.hidden = false;
    paymentForm.hidden = false;
    paymentStatus.hidden = true;
    continueButton.hidden = true;
    checkStatusButton.hidden = true;
    payNowButton.disabled = paymentIsPending;
    payNowButton.textContent = 'Pay Now';
    checkoutPanel.scrollIntoView({ behavior: 'smooth', block: 'center' });

    const savedReference = window.localStorage.getItem(getPaymentReferenceStorageKey(selectedEvent.id));
    if (savedReference) {
        paymentIsPending = true;
        checkPayment(savedReference);
    }
}

chooseEventButtons.forEach((button) => {
    button.addEventListener('click', () => {
        selectEvent(button);
    });
});

const matchedEventButton = Array.from(chooseEventButtons).find(
    (button) => button.dataset.eventId === requestedEventId
);
if (matchedRoomId && matchedEventButton) {
    eventsTitle.textContent = 'Your room is ready';
    eventsDescription.textContent = 'Your matched players are here. Choose an entry option below to see its fee.';
    selectEvent(matchedEventButton);
} else if (matchedRoomId) {
    eventsDescription.textContent = 'This match room payment link is invalid. Return to the lobby and join a room again.';
}

async function checkPayment(reference) {
    isCheckingStatus = true;
    activeReference = reference;
    setWaiting(true);
    checkStatusButton.hidden = true;
    showPaymentStatus(
        activeTestMode
            ? 'Checking the simulated Paystack test payment. Test Mode does not send an STK prompt to a real phone.'
            : 'Waiting for the M-PESA prompt. Check your phone and authorize the payment. This can take up to 3 minutes.',
        'pending'
    );

    const deadline = Date.now() + 180000;

    while (isCheckingStatus && Date.now() < deadline) {
        try {
            const response = await fetch(`/api/payments/mpesa/verify?reference=${encodeURIComponent(reference)}`, {
                headers: { Accept: 'application/json' }
            });
            const result = await readApiResponse(response);

            if (result.status === 'success') {
                if (selectedEvent && result.eventName !== selectedEvent.name) {
                    isCheckingStatus = false;
                    paymentIsPending = false;
                    setWaiting(false);
                    showPaymentStatus(
                        `Your previous payment was for ${result.eventName}. Choose that event to continue without paying again.`,
                        'error'
                    );
                    return;
                }

                isCheckingStatus = false;
                paymentIsPending = false;
                setWaiting(false);
                window.localStorage.setItem(getPaymentReferenceStorageKey(selectedEvent.id), reference);
                window.localStorage.setItem(LAST_PAID_PAYMENT_REFERENCE_KEY, reference);
                paymentForm.hidden = true;
                checkStatusButton.hidden = true;
                continueButton.hidden = false;
                showPaymentStatus(`Payment confirmed for ${result.eventName}. Continue to submit your screenshot; you will not be charged again.`, 'success');
                return;
            }

            if (result.status === 'failed') {
                isCheckingStatus = false;
                paymentIsPending = false;
                setWaiting(false);
                const storageKey = getPaymentReferenceStorageKey(selectedEvent.id);
                if (window.localStorage.getItem(storageKey) === reference) {
                    window.localStorage.removeItem(storageKey);
                }
                payNowButton.disabled = false;
                payNowButton.textContent = 'Try payment again';
                checkStatusButton.hidden = true;
                continueButton.hidden = true;
                showPaymentStatus(result.message || 'Payment failed or was cancelled. No entry has been confirmed.', 'failure');
                return;
            }
        } catch (error) {
            isCheckingStatus = false;
            setWaiting(false);
            checkStatusButton.hidden = false;
            showPaymentStatus(`${getFetchErrorMessage(error)} You can check the payment status again.`, 'error');
            return;
        }

        await wait(10000);
        if (!isCheckingStatus) {
            return;
        }
    }

    isCheckingStatus = false;
    setWaiting(false);
    checkStatusButton.hidden = false;
    showPaymentStatus('Payment is not confirmed yet. Check your phone for the M-PESA prompt. You can check the status again.', 'pending');
}

paymentForm.addEventListener('submit', async (event) => {
    event.preventDefault();

    if (window.location.protocol === 'file:') {
        showPaymentStatus(getFetchErrorMessage(new TypeError()), 'error');
        return;
    }

    if (!selectedEvent) {
        showPaymentStatus('Choose an event before starting payment.', 'error');
        return;
    }

    paymentIsPending = true;
    activeTestMode = false;
    setWaiting(true);
    checkStatusButton.hidden = true;
    stopWaitingButton.hidden = true;
    continueButton.hidden = true;
    showPaymentStatus('Securely requesting your M-PESA STK prompt from Paystack…', 'pending');

    try {
        const response = await fetch('/api/payments/mpesa/stk-push', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({
                eventId: selectedEvent.id,
                email: payerEmail.value.trim(),
                phone: payerPhone.value.trim()
            })
        });
        const result = await readApiResponse(response);

        activeReference = result.reference;
        window.localStorage.setItem(getPaymentReferenceStorageKey(selectedEvent.id), activeReference);
        activeTestMode = result.testMode === true;
        paymentSpinner.hidden = true;
        showPaymentStatus(result.displayText || 'STK prompt sent. Check your phone and authorize the payment.', 'pending');
        await checkPayment(activeReference);
    } catch (error) {
        paymentIsPending = false;
        setWaiting(false);
        showPaymentStatus(getFetchErrorMessage(error), 'error');
    }
});

continueButton.addEventListener('click', () => {
    if (!activeReference) {
        showPaymentStatus('The verified payment reference is unavailable. Check the payment status again.', 'error');
        return;
    }

    const query = new URLSearchParams({ reference: activeReference });
    window.location.assign(`eFootball.html?${query}`);
});

stopWaitingButton.addEventListener('click', () => {
    isCheckingStatus = false;
    setWaiting(false);
    checkStatusButton.hidden = false;
    showPaymentStatus(
        activeTestMode
            ? 'Stopped checking the test payment. Check its status again before trying another payment.'
            : 'Stopped checking. This does not cancel an STK prompt already sent; the payment may still complete. Check status again before retrying.',
        'pending'
    );
});

checkStatusButton.addEventListener('click', () => {
    if (activeReference) {
        checkPayment(activeReference);
    }
});
