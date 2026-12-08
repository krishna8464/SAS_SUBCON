(() => {
    if ("serviceWorker" in navigator) {
        navigator.serviceWorker.addEventListener("message", event => {
            if (event.data?.type !== "SESSION_EXPIRED") return;
            localStorage.removeItem("token");
            localStorage.removeItem("role");
            localStorage.removeItem("userId");
            window.location.replace("/user/login-page");
        });
    }
    const canRegisterServiceWorker = "serviceWorker" in navigator
        && (window.isSecureContext || ["localhost", "127.0.0.1"].includes(window.location.hostname));

    if (canRegisterServiceWorker) {
        navigator.serviceWorker.register("/sw.js", { scope: "/" })
            .then(async registration => {
                await registration.update().catch(() => {});
                await navigator.serviceWorker.ready.catch(() => {});
            })
            .catch(() => {});
    }

    let installPrompt = null;
    let installButton = null;

    const addInstallButton = () => {
        const target = document.querySelector("header .sas-header-controls")
            || document.querySelector("header")
            || document.body;
        if (!target) return;

        if (!installButton) {
            installButton = document.createElement("button");
            installButton.id = "pwaInstallButton";
            installButton.className = "pwa-install-button";
            if (target === document.body) {
                installButton.classList.add("pwa-install-button--floating");
            }
            installButton.type = "button";
            installButton.textContent = "Install App";
            installButton.addEventListener("click", async () => {
                if (!installPrompt) return;

                const prompt = installPrompt;
                const button = installButton;
                installPrompt = null;
                button.disabled = true;
                try {
                    await prompt.prompt();
                    await prompt.userChoice;
                } catch (error) {
                    console.error("SAS_SUBCON install prompt failed:", error);
                }
                button.remove();
                if (installButton === button) installButton = null;
            });
        }

        if (!installButton.isConnected) target.appendChild(installButton);
    };

    window.addEventListener("beforeinstallprompt", (event) => {
        event.preventDefault();
        installPrompt = event;
        addInstallButton();
    });

    window.addEventListener("appinstalled", () => {
        installPrompt = null;
        if (installButton) installButton.remove();
        installButton = null;
    });
})();
