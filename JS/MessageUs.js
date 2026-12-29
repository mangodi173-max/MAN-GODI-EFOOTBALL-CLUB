const contactForm = document.getElementById('contactForm');

contactForm.addEventListener('submit', (event) => {
    event.preventDefault();

    const name = document.getElementById('senderName').value.trim();
    const email = document.getElementById('senderEmail').value.trim();
    const subject = document.getElementById('messageSubject').value.trim();
    const message = document.getElementById('messageBody').value.trim();
    const body = `Name: ${name}\nReply email: ${email}\n\n${message}`;
    const mailto = `mailto:mangodiefootballclub@gmail.com?subject=${encodeURIComponent(`manGodi Club: ${subject}`)}&body=${encodeURIComponent(body)}`;

    window.location.href = mailto;
});
