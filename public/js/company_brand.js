(function () {
  function ensureFavicon() {
    if (!document.querySelector('link[rel="icon"]')) {
      const link = document.createElement('link');
      link.rel = 'icon';
      link.type = 'image/svg+xml';
      link.href = '/images/sas-subcon-favicon.svg?v=2';
      document.head.appendChild(link);
    }
  }

  function injectBrand() {
    ensureFavicon();
    // If logo already present in page markup, don't duplicate
    if (document.querySelector('[data-company-brand]') || document.querySelector('.sas-nav-logo-badge')) return;

    const path = window.location.pathname || '';
    if (path === '/user/login-page' || path === '/') return;

    const logoBadge = document.createElement('a');
    logoBadge.href = '/user/dashboard-view';
    logoBadge.className = 'sas-nav-logo-badge';
    logoBadge.setAttribute('data-company-brand', 'true');
    logoBadge.title = 'SEEH AL SARYA Engineering LLC';

    const logo = document.createElement('img');
    logo.src = '/images/sas-subcon-logo.svg';
    logo.alt = 'SEEH AL SARYA Engineering LLC';
    logo.className = 'sas-nav-logo-img';
    logoBadge.appendChild(logo);

    const targetContainer = document.querySelector('.sas-brand-slot') || 
                            document.querySelector('header h1') || 
                            document.querySelector('header .max-w-7xl > div') ||
                            document.querySelector('.dashboard-header .flex') ||
                            document.querySelector('header');
    if (targetContainer) {
      if (targetContainer.tagName === 'H1') {
        targetContainer.parentElement.insertBefore(logoBadge, targetContainer);
      } else {
        targetContainer.prepend(logoBadge);
      }
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', injectBrand);
  } else {
    injectBrand();
  }
})();
