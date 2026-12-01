(function () {
  const token = localStorage.getItem('token');
  const role = localStorage.getItem('role');
  const currentPath = window.location.pathname;

  const roleRoutes = {
    '/user/manage-users': ['HO', 'ERP_TEAM', 'DEVELOPER'],
    '/site/manage-sites': ['HO', 'ERP_TEAM', 'DEVELOPER', 'SITE_MANAGER'],
    '/supplier/manage-suppliers': ['HO', 'ERP_TEAM', 'DEVELOPER'],
    '/designation/manage-designations': ['HO', 'ERP_TEAM', 'DEVELOPER', 'SITE_MANAGER'],
    '/mobilization/portal': ['SUPPLIER', 'HO', 'ERP_TEAM', 'DEVELOPER'],
    '/mobilization/submissions': ['SUPPLIER', 'HO', 'ERP_TEAM', 'DEVELOPER'],
    '/mobilization/add-worker': ['SUPPLIER', 'HO', 'ERP_TEAM', 'DEVELOPER'],
    '/mobilization/bulk-upload': ['SUPPLIER', 'HO', 'ERP_TEAM', 'DEVELOPER'],
    '/user/medic-dashboard': ['SITE_MEDIC', 'HO', 'ERP_TEAM', 'DEVELOPER'],
    '/user/hse-dashboard': ['SITE_HSE', 'HO', 'ERP_TEAM', 'DEVELOPER'],
    '/admin-review/medic-deck': ['SITE_MEDIC', 'HO', 'ERP_TEAM', 'DEVELOPER'],
    '/admin-review/hse-deck': ['SITE_HSE', 'HO', 'ERP_TEAM', 'DEVELOPER'],
    '/admin-review/report': ['HO', 'ERP_TEAM', 'DEVELOPER', 'GM']
  };

  const redirectByRole = () => {
    if (!role) return '/user/login-page';
    if (role === 'SUPPLIER') return '/mobilization/portal';
    if (role === 'SITE_MEDIC') return '/admin-review/medic-deck';
    if (role === 'SITE_HSE') return '/admin-review/hse-deck';
    return '/user/dashboard-view';
  };

  const injectDashboardButton = () => {
    if (role !== 'GM' && !['/user/dashboard-view', '/user/login-page'].includes(currentPath)) {
      const existing = document.querySelector('[data-sas-dashboard-link]');
      if (!existing) {
        const button = document.createElement('a');
        button.href = '/user/dashboard-view';
        button.setAttribute('data-sas-dashboard-link', 'true');
        button.className = 'bg-violet-600/20 hover:bg-violet-600/30 text-violet-200 text-xs font-bold px-3 py-2 rounded-xl border border-violet-500/30 transition';
        button.innerHTML = 'Dashboard';

        const nav = document.querySelector('header nav') || document.querySelector('header .flex.flex-wrap') || document.querySelector('header');
        if (nav) {
          nav.appendChild(button);
        } else {
          const fallback = document.createElement('div');
          fallback.style.cssText = 'position:fixed;top:12px;right:12px;z-index:10000';
          fallback.appendChild(button);
          document.body.appendChild(fallback);
        }
      }
    }
  };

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

  const allowedRoles = roleRoutes[currentPath];
  if (allowedRoles && role && !allowedRoles.includes(role)) {
    window.location.replace('/user/dashboard-view');
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', injectDashboardButton);
  } else {
    injectDashboardButton();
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
