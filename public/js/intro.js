'use strict';

window.CinematicIntro = (() => {
  const { $, INTRO_SEEN_KEY } = window.AppUtils;
  let rafId = null;
  let timers = [];

  function hasSeenIntro() {
    try {
      return localStorage.getItem(INTRO_SEEN_KEY) === 'true';
    } catch (error) {
      return false;
    }
  }

  function markIntroSeen() {
    try {
      localStorage.setItem(INTRO_SEEN_KEY, 'true');
    } catch (error) {}
  }

  function clearTimers() {
    timers.forEach(clearTimeout);
    timers = [];
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
  }

  function startParticles(canvas) {
    if (!canvas || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const resize = () => {
      canvas.width = window.innerWidth;
      canvas.height = window.innerHeight;
    };
    resize();

    const particles = Array.from({ length: 34 }, () => ({
      x: Math.random() * canvas.width,
      y: Math.random() * canvas.height,
      r: Math.random() * 2.2 + 0.6,
      vx: (Math.random() - 0.5) * 0.45,
      vy: -(Math.random() * 0.55 + 0.15),
      alpha: Math.random() * 0.55 + 0.2
    }));

    const tick = () => {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      for (const p of particles) {
        p.x += p.vx;
        p.y += p.vy;
        if (p.y < -10) p.y = canvas.height + 10;
        if (p.x < -10) p.x = canvas.width + 10;
        if (p.x > canvas.width + 10) p.x = -10;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(255, 55, 55, ${p.alpha})`;
        ctx.fill();
      }
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
  }

  function play({ force = false, onComplete } = {}) {
    const overlay = $('cinematicIntro');
    if (!overlay) {
      onComplete?.();
      return;
    }

    if (!force && hasSeenIntro()) {
      overlay.hidden = true;
      onComplete?.();
      return;
    }

    clearTimers();
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
    overlay.dataset.phase = 'black';
    overlay.hidden = false;

    const finish = () => {
      clearTimers();
      markIntroSeen();
      overlay.dataset.phase = 'transition';
      timers.push(setTimeout(() => {
        overlay.hidden = true;
        onComplete?.();
      }, reduced ? 20 : 520));
    };

    const skipBtn = $('introSkip');
    if (skipBtn) {
      skipBtn.onclick = finish;
    }

    if (reduced) {
      overlay.dataset.phase = 'reveal';
      timers.push(setTimeout(finish, 450));
      return;
    }

    startParticles($('introParticles'));

    // Phase 1 (0-320ms): Black screen -> Phase 2 (320ms): 3D Play Brand Reveal
    timers.push(setTimeout(() => {
      overlay.dataset.phase = 'reveal';
    }, 320));

    // Phase 3 (1900ms): Camera Zoom toward Play Button
    timers.push(setTimeout(() => {
      overlay.dataset.phase = 'zoom';
    }, 1950));

    // Phase 4 (2650ms): Smooth Transition into Auth / App
    timers.push(setTimeout(finish, 2680));
  }

  return { play, hasSeenIntro, markIntroSeen };
})();
