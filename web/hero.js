import { animate, stagger } from 'https://cdn.jsdelivr.net/npm/motion@12.0.0/+esm';

const landing = document.querySelector('#landing');
const dashboard = document.querySelector('#dashboard');
const launch = document.querySelector('#launch');
const seen = sessionStorage.getItem('atlas-lifecycle-landing-seen');

function enterDashboard() {
  animate(landing, { opacity: [1, 0], y: [0, -18] }, { duration: 0.38, ease: 'easeInOut' })
    .finished.then(() => { landing.hidden = true; dashboard.classList.add('visible'); window.scrollTo({ top: 0, behavior: 'smooth' }); });
  sessionStorage.setItem('atlas-lifecycle-landing-seen', 'true');
}

if (seen) {
  landing.hidden = true;
  dashboard.classList.add('visible');
} else {
  animate('.landing-nav, .hero-kicker, .hero-copy h1, .hero-lede, .hero-actions, .hero-card, .landing-foot',
    { opacity: [0, 1], y: [22, 0] }, { delay: stagger(0.1, { startDelay: 0.15 }), duration: 0.75, ease: [0.16, 1, 0.3, 1] });
  animate('.hero-orbit', { rotate: [0, 360] }, { duration: 30, repeat: Infinity, ease: 'linear' });
  animate('.hero-card', { y: [0, -9, 0] }, { duration: 4, repeat: Infinity, ease: 'easeInOut' });
}
launch.addEventListener('click', enterDashboard);
