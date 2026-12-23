'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { clearCache, useCachedFetch } from '@/lib/hooks/useCachedFetch';
import { adoptAccountAppearance, setAppearance, useAppearance } from '@/lib/appearance/store';
import { NAV_ITEMS, menuItems, mobileBarItems, type PanelUser } from '@/lib/navigation';

/** Visual-viewport shrink beyond this many px means the OSK is up. */
const KEYBOARD_THRESHOLD_PX = 150;

/** Session, route flags, sidebar state and the Electron integrations. */
export function usePanelShell() {
    const router = useRouter();
    const pathname = usePathname();

    // The signed-in user comes from a shared cache, so navigating between panel
    // pages never re-fetches it or flashes the shell behind a spinner — the
    // cached user paints instantly and revalidates in the background.
    const { data: meData, error: meError } = useCachedFetch<{ user: PanelUser }>('/api/auth/me');
    const user = meData?.user ?? null;

    // Same cache key the (unfiltered) dashboard server list uses, so this is
    // typically a free cache hit rather than an extra request — only used here
    // to know whether the user has saved a server, for the star nudge.
    const { data: serversData } = useCachedFetch<{ servers: unknown[] }>('/api/servers');
    const serverCount = serversData?.servers.length ?? 0;

    const appearance = useAppearance();
    const collapsed = appearance.nav === 'rail';
    const [isElectron, setIsElectron] = useState(false);

    // The account's saved look wins over this device's copy (a change made
    // on another device, or the first sign-in here).
    useEffect(() => {
        adoptAccountAppearance(user?.appearance);
    }, [user?.appearance]);

    // "Start on: Sessions" — once per visit, landing on the server list
    // takes you to your open connections instead.
    const startDoneRef = useRef(false);
    useEffect(() => {
        if (!user || startDoneRef.current) return;
        startDoneRef.current = true;
        const key = 'termi-start-page-applied';
        try {
            if (sessionStorage.getItem(key)) return;
            sessionStorage.setItem(key, '1');
        } catch {
            /* no session storage: still fine to apply once per mount */
        }
        // The account's choice: on a new device, `appearance` is still the default here.
        const { startPage } = user.appearance ?? appearance;
        if (startPage === 'sessions' && pathname === '/panel') {
            router.replace('/panel/sessions');
        }
    }, [user, appearance, pathname, router]);

    // True while the on-screen keyboard is open (mobile/PWA). A fixed
    // bottom-0 element stays pinned to the layout viewport, which the keyboard
    // does not shrink — so it would otherwise float on top of the keyboard.
    const [keyboardOpen, setKeyboardOpen] = useState(false);

    const [resendingVerification, setResendingVerification] = useState(false);
    const [verificationSent, setVerificationSent] = useState(false);

    const isSessionsPage = pathname === '/panel/sessions';
    const isLocalPage = pathname === '/panel/local';
    const isConnectPage = pathname.startsWith('/panel/connect/');
    // A chat fills the screen like a terminal: no page padding, no phone bar.
    const isAssistantPage = pathname === '/panel/assistant';

    // Remember the last-visited panel page so a signed-in user who closes the
    // browser and later opens termi.run lands back where they left off,
    // instead of the marketing page (read in app/page.tsx).
    useEffect(() => {
        const maxAge = 60 * 60 * 24 * 400; // ~400 days — the browser-enforced cap
        document.cookie = `termi_last_path=${encodeURIComponent(pathname)}; path=/; max-age=${maxAge}; SameSite=Lax`;
    }, [pathname]);

    // A "root" page maps directly to a primary nav item. Anything deeper
    // (server detail, settings sub-page, connect…) is a sub-page that needs
    // a back affordance on mobile/PWA. Sessions and the local terminal are
    // exceptions: sessions IS a primary nav item, and local terminal isn't,
    // but both hide the bottom nav to give the terminal the full viewport —
    // so unlike the other nav items they still need the back button rather
    // than just the home-logo link.
    const isRootPage = Object.values(NAV_ITEMS).some((n) => n.href === pathname) && !isSessionsPage;

    const openLocalTerminal = useCallback(() => {
        router.push('/panel/local');
    }, [router]);

    /**
     * Go back through the navigation history. Used by the Electron desktop
     * app and the mobile/PWA top-bar back button. In an iOS standalone PWA
     * there is no browser chrome, so this is the only way back — fall back to
     * the panel root when there is no in-app history (e.g. deep link / reload).
     */
    const goBack = useCallback(() => {
        if (typeof window === 'undefined') return;
        if (window.history.length > 1) router.back();
        else router.push('/panel');
    }, [router]);

    // Terminals re-fit when the menu changes width or moves.
    useEffect(() => {
        const t = setTimeout(() => window.dispatchEvent(new Event('resize')), 250);
        return () => clearTimeout(t);
    }, [appearance.nav, appearance.navSide]);

    const toggleCollapsed = useCallback(() => {
        setAppearance({ nav: collapsed ? 'sidebar' : 'rail' });
    }, [collapsed]);

    const env = { isElectron };
    const desktopItems = menuItems(appearance.menu, env);
    const phoneItems = mobileBarItems(appearance.menu, env);

    //  Electron: auto-open the local terminal once per app launch
    const autoOpenDoneRef = useRef(false);
    useEffect(() => {
        if (autoOpenDoneRef.current) return;
        if (typeof window === 'undefined' || !window.electronAPI?.isElectron) return;
        const key = 'electron-local-auto-opened';
        if (sessionStorage.getItem(key)) return;
        autoOpenDoneRef.current = true;
        sessionStorage.setItem(key, '1');
        router.push('/panel/local');
    }, [router]);

    //  Electron: navigate when the native "Go" menu is used
    useEffect(() => {
        const api = typeof window !== 'undefined' ? window.electronAPI : undefined;
        if (!api?.onNavigate) return;
        return api.onNavigate((routePath) => router.push(routePath));
    }, [router]);

    //  Electron: shell commands target the sessions workspace, which is only
    //  visible on /panel/sessions — bring it into view before it handles them.
    useEffect(() => {
        const api = typeof window !== 'undefined' ? window.electronAPI : undefined;
        if (!api?.onCommand) return;
        return api.onCommand((command) => {
            if (command.startsWith('shell:') || command === 'palette:open') {
                router.push('/panel/sessions');
            }
        });
    }, [router]);

    useEffect(() => {
        if (typeof window === 'undefined') return;
        setIsElectron(Boolean(window.electronAPI?.isElectron));
    }, []);

    //  Detect the on-screen keyboard via the VisualViewport API so we can
    //  hide the fixed bottom nav while typing (otherwise it overlaps the
    //  keyboard on iOS/Android PWAs).
    useEffect(() => {
        const vv = typeof window !== 'undefined' ? window.visualViewport : null;
        if (!vv) return;
        const onResize = () => {
            // The keyboard is open when the visual viewport is meaningfully
            // shorter than the layout viewport (innerHeight does not shrink).
            setKeyboardOpen(window.innerHeight - vv.height > KEYBOARD_THRESHOLD_PX);
        };
        vv.addEventListener('resize', onResize);
        onResize();
        return () => vv.removeEventListener('resize', onResize);
    }, []);

    // A failed /api/auth/me (expired session, network) means we're not signed in.
    useEffect(() => {
        // A locked session shows the lock screen (AppLock) instead.
        if (meError && meError.message !== 'locked') router.push('/login');
    }, [meError, router]);

    useEffect(() => {
        if (isSessionsPage) {
            const t = setTimeout(() => window.dispatchEvent(new Event('resize')), 80);
            return () => clearTimeout(t);
        }
    }, [isSessionsPage]);

    const logout = useCallback(async () => {
        await fetch('/api/auth/logout', { method: 'POST' });
        clearCache(); // drop cached user/servers so a re-login starts clean
        router.push('/login');
    }, [router]);

    const resendVerification = useCallback(async () => {
        setResendingVerification(true);
        try {
            await fetch('/api/auth/send-verification', { method: 'POST' });
            setVerificationSent(true);
        } finally {
            setResendingVerification(false);
        }
    }, []);

    return {
        user,
        serverCount,
        pathname,
        collapsed,
        toggleCollapsed,
        navStyle: appearance.nav,
        navSide: appearance.navSide,
        desktopItems,
        phoneItems,
        isElectron,
        keyboardOpen,
        isSessionsPage,
        isLocalPage,
        isConnectPage,
        isAssistantPage,
        isRootPage,
        openLocalTerminal,
        goBack,
        logout,
        verification: {
            resending: resendingVerification,
            sent: verificationSent,
            resend: resendVerification,
        },
    };
}
