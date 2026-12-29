const registerBtn = document.getElementById('registerBtn');
const playToEarnBtn = document.getElementById('playToEarnBtn');
const infoModal = document.getElementById('infoModal');
const closeModalBtn = document.getElementById('closeModalBtn');
const modalActionBtn = document.getElementById('modalActionBtn');
const modalTitle = document.getElementById('modalTitle');
const modalText = document.getElementById('modalText');

function openModal(title, message) {
    modalTitle.textContent = title;
    modalText.textContent = message;
    infoModal.classList.add('active');
}

function closeModal() {
    infoModal.classList.remove('active');
}


playToEarnBtn.addEventListener('click', () => {
    openModal(
        'Play to Earn',
        'Compete in official manGodi eFootball Club matches and tournaments to earn rewards. Portal coming soon.'
    );
});

if (window.location.hash === '#play-to-earn') {
    openModal(
        'Play to Earn',
        'Compete in official manGodi eFootball Club matches and tournaments to earn rewards. Portal coming soon.'
    );
}

closeModalBtn.addEventListener('click', closeModal);
modalActionBtn.addEventListener('click', closeModal);

infoModal.addEventListener('click', (event) => {
    if (event.target === infoModal) {
        closeModal();
    }
});