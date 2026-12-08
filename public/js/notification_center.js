(function () {
    const token = localStorage.getItem('token');
    if (!token || document.getElementById('sasNotificationCenter')) return;

    const wrapper = document.createElement('div');
    wrapper.id = 'sasNotificationCenter';
    wrapper.className = 'fixed bottom-5 right-5 z-[90] flex flex-col items-end gap-2';

    const panel = document.createElement('section');
    panel.className = 'hidden w-[min(24rem,calc(100vw-2rem))] overflow-hidden rounded-2xl border border-slate-700 bg-slate-900 text-slate-100 shadow-2xl';
    panel.setAttribute('aria-label', 'Notifications');
    panel.innerHTML = `
        <div class="flex items-center justify-between border-b border-slate-700 bg-slate-950 px-4 py-3">
            <div>
                <h2 class="text-sm font-black text-white">Action center</h2>
                <p class="text-[10px] text-slate-400">Role-based application updates and escalations</p>
            </div>
            <button type="button" data-mark-all class="text-[10px] font-bold text-emerald-300 hover:text-emerald-200">Mark all read</button>
        </div>
        <div data-notification-list class="max-h-[65vh] space-y-2 overflow-y-auto p-3" aria-live="polite"></div>
    `;

    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'relative rounded-full border border-emerald-500/40 bg-emerald-700 px-4 py-3 text-xs font-black text-white shadow-xl hover:bg-emerald-600';
    toggle.setAttribute('aria-label', 'Open action center');
    toggle.innerHTML = '🔔 <span>Actions</span><span data-unread-badge class="ml-1 rounded-full bg-rose-600 px-1.5 py-0.5 text-[10px]">0</span>';

    wrapper.append(panel, toggle);
    document.body.appendChild(wrapper);

    const list = panel.querySelector('[data-notification-list]');
    const unreadBadge = toggle.querySelector('[data-unread-badge]');
    let panelOpen = false;

    function renderNotifications(notifications, unreadCount) {
        unreadBadge.textContent = unreadCount > 99 ? '99+' : String(unreadCount || 0);
        unreadBadge.classList.toggle('hidden', !unreadCount);
        list.replaceChildren();

        if (!notifications.length) {
            const empty = document.createElement('p');
            empty.className = 'px-2 py-6 text-center text-xs text-slate-400';
            empty.textContent = 'No recent actions or notifications.';
            list.appendChild(empty);
            return;
        }

        notifications.forEach(notification => {
            const item = document.createElement('article');
            item.className = `rounded-xl border p-3 ${notification.read_at ? 'border-slate-800 bg-slate-900' : 'border-emerald-500/30 bg-emerald-500/5'}`;

            const heading = document.createElement('div');
            heading.className = 'flex items-start justify-between gap-2';
            const title = document.createElement('a');
            title.className = 'text-xs font-black text-white hover:text-emerald-300';
            title.href = notification.href || '/user/dashboard-view';
            title.textContent = notification.title || 'Application update';
            const date = document.createElement('time');
            date.className = 'shrink-0 text-[9px] text-slate-500';
            date.dateTime = notification.createdAt || '';
            date.textContent = notification.createdAt ? new Date(notification.createdAt).toLocaleString() : '';
            heading.append(title, date);

            const message = document.createElement('p');
            message.className = 'mt-2 text-[11px] leading-relaxed text-slate-300';
            message.textContent = notification.message || '';
            item.append(heading, message);

            if (!notification.read_at) {
                const readButton = document.createElement('button');
                readButton.type = 'button';
                readButton.className = 'mt-2 text-[10px] font-bold text-emerald-300 hover:text-emerald-200';
                readButton.textContent = 'Mark read';
                readButton.addEventListener('click', () => markRead(notification._id));
                item.appendChild(readButton);
            }
            list.appendChild(item);
        });
    }

    async function loadNotifications() {
        try {
            const response = await fetch('/user/notifications', {
                headers: { Authorization: `Bearer ${token}` }
            });
            const data = await response.json();
            if (response.status === 401 || (response.status === 403 && /session|log in|login|valid|inactive|expired/i.test(data.message || ''))) {
                localStorage.removeItem('token');
                localStorage.removeItem('role');
                localStorage.removeItem('userId');
                window.location.replace('/user/login-page');
                return;
            }
            if (!response.ok) throw new Error(data.message || 'Notifications are unavailable.');
            renderNotifications(data.notifications || [], data.unreadCount || 0);
        } catch (error) {
            list.replaceChildren();
            const failure = document.createElement('p');
            failure.className = 'px-2 py-6 text-center text-xs text-rose-300';
            failure.textContent = error.message || 'Notifications are unavailable.';
            list.appendChild(failure);
        }
    }

    async function markRead(notificationId) {
        try {
            const response = await fetch(`/user/notifications/${encodeURIComponent(notificationId)}/read`, {
                method: 'PUT',
                headers: { Authorization: `Bearer ${token}` }
            });
            const data = await response.json();
            if (response.status === 401 || (response.status === 403 && /session|log in|login|valid|inactive|expired/i.test(data.message || ''))) {
                localStorage.removeItem('token');
                window.location.replace('/user/login-page');
                return;
            }
            if (!response.ok) throw new Error(data.message || 'Unable to mark the notification as read.');
            await loadNotifications();
        } catch (error) {
            const failure = document.createElement('p');
            failure.className = 'px-2 py-3 text-xs text-rose-300';
            failure.textContent = error.message || 'Unable to update notification.';
            list.prepend(failure);
        }
    }

    panel.querySelector('[data-mark-all]').addEventListener('click', async () => {
        try {
            const response = await fetch('/user/notifications/read-all', {
                method: 'PUT',
                headers: { Authorization: `Bearer ${token}` }
            });
            const data = await response.json();
            if (response.status === 401 || (response.status === 403 && /session|log in|login|valid|inactive|expired/i.test(data.message || ''))) {
                localStorage.removeItem('token');
                window.location.replace('/user/login-page');
                return;
            }
            if (!response.ok) throw new Error(data.message || 'Unable to mark notifications as read.');
            await loadNotifications();
        } catch (error) {
            const failure = document.createElement('p');
            failure.className = 'px-2 py-3 text-xs text-rose-300';
            failure.textContent = error.message || 'Unable to update notifications.';
            list.prepend(failure);
        }
    });

    toggle.addEventListener('click', () => {
        panelOpen = !panelOpen;
        panel.classList.toggle('hidden', !panelOpen);
        if (panelOpen) loadNotifications();
    });

    loadNotifications();
    window.setInterval(() => {
        if (document.visibilityState === 'visible') loadNotifications();
    }, 60000);
})();
