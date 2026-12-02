(function () {
  const token = localStorage.getItem('token');
  const currentPath = window.location.pathname;

  if (!token) {
    if (currentPath !== '/user/login-page') {
      window.location.replace('/user/login-page');
    }
    return;
  }

  if (currentPath === '/user/login-page') {
    window.location.replace('/user/dashboard-view');
    return;
  }

  async function synchronizeNavigation() {
    try {
      const response = await fetch('/user/page-access', {
        headers: { 'Authorization': `Bearer ${token}` },
        credentials: 'same-origin'
      });
      if (!response.ok) return;
      const data = await response.json();
      const pages = Array.isArray(data.pages) ? data.pages : [];
      const catalogByPath = new Map();
      (data.catalog || []).forEach(page => {
        const keys = catalogByPath.get(page.path) || [];
        keys.push(page.key);
        catalogByPath.set(page.path, keys);
      });
      const header = document.querySelector('header');
      const nav = document.querySelector('header nav');

      if (nav) {
        nav.querySelectorAll('a[href]').forEach(link => {
          const path = new URL(link.href, window.location.origin).pathname;
          const pageKeys = catalogByPath.get(path);
          if (pageKeys) {
            const permitted = pageKeys.some(key =>
            data.permissions && data.permissions[key] && data.permissions[key].includes('view')
            );
            link.hidden = !permitted;
            link.classList.toggle('hidden', !permitted);
          }
        });

        pages.filter(page => page.navigation !== false && page.path !== currentPath).forEach(page => {
          const existing = [...nav.querySelectorAll('a[href]')].some(link =>
            new URL(link.href, window.location.origin).pathname === page.path
          );
          if (existing) return;
          const link = document.createElement('a');
          link.href = page.path;
          link.textContent = page.label;
          link.className = 'rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-xs font-bold text-slate-200 hover:bg-slate-700';
          nav.appendChild(link);
        });
      }

      const dashboard = pages.find(page => page.key === 'dashboard');
      const dashboardAlreadyInNav = nav && [...nav.querySelectorAll('a[href]')].some(link =>
        new URL(link.href, window.location.origin).pathname === '/user/dashboard-view'
      );
      if (dashboard && currentPath !== '/user/dashboard-view' && header
          && !document.querySelector('[data-sas-dashboard-link]') && !dashboardAlreadyInNav) {
        const button = document.createElement('a');
        button.href = dashboard.path;
        button.setAttribute('data-sas-dashboard-link', 'true');
        button.className = 'sas-dashboard-link';
        button.setAttribute('aria-label', 'Go to dashboard');
        button.textContent = 'Dashboard';
        const destination = nav || header.querySelector('.flex.flex-wrap') || header;
        destination.appendChild(button);
      }
    } catch (error) {
      console.error('Unable to synchronize page navigation:', error.message);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', synchronizeNavigation);
  } else {
    synchronizeNavigation();
  }

  window.handleLogout = async function () {
    const authToken = localStorage.getItem('token');
    try {
      await fetch('/user/logout', {
        method: 'POST',
        headers: authToken ? { 'Authorization': `Bearer ${authToken}` } : {}
      });
    } catch (_) {}
    localStorage.clear();
    window.location.href = '/user/login-page';
  };
})();
