import { useEffect, useState } from 'react';

const PWA_SESSION_KEY = 'live_channels_pwa_mode_v1';

const DISPLAY_MODE_QUERIES = [
  '(display-mode: standalone)',
  '(display-mode: window-controls-overlay)',
] as const;

function markStandaloneSession(): void {
  try {
    window.sessionStorage.setItem(PWA_SESSION_KEY, '1');
  } catch {
    // Ignore sessionStorage errors in restricted contexts
  }
}

function hasStandaloneSessionFlag(): boolean {
  try {
    return window.sessionStorage.getItem(PWA_SESSION_KEY) === '1';
  } catch {
    return false;
  }
}

function detectStandalonePWA(): boolean {
  if (typeof window === 'undefined') {
    return false;
  }

  try {
    const searchParams = new URLSearchParams(window.location.search);
    if (searchParams.get('source') === 'pwa') {
      markStandaloneSession();
      return true;
    }
  } catch {
    // Ignore URL parsing errors
  }

  const nav = window.navigator as Navigator & { standalone?: boolean };
  if (nav.standalone === true) {
    markStandaloneSession();
    return true;
  }

  if (typeof window.matchMedia === 'function') {
    for (const query of DISPLAY_MODE_QUERIES) {
      if (window.matchMedia(query).matches) {
        markStandaloneSession();
        return true;
      }
    }

    // Only treat display-mode: fullscreen as PWA if launched as a standalone PWA,
    // never when entering Fullscreen / F11 from a standard browser tab.
    if (
      window.matchMedia('(display-mode: fullscreen)').matches &&
      hasStandaloneSessionFlag()
    ) {
      return true;
    }
  }

  return hasStandaloneSessionFlag();
}

if (typeof window !== 'undefined') {
  detectStandalonePWA();
}

export function useIsStandalonePWA(): boolean {
  const [isStandalonePWA, setIsStandalonePWA] = useState<boolean>(() => detectStandalonePWA());

  useEffect(() => {
    setIsStandalonePWA(detectStandalonePWA());

    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return;
    }

    const mediaLists = DISPLAY_MODE_QUERIES.map((query) => window.matchMedia(query));
    const handleChange = () => {
      setIsStandalonePWA(detectStandalonePWA());
    };

    for (const mql of mediaLists) {
      if (typeof mql.addEventListener === 'function') {
        mql.addEventListener('change', handleChange);
      } else if (typeof mql.addListener === 'function') {
        mql.addListener(handleChange);
      }
    }

    return () => {
      for (const mql of mediaLists) {
        if (typeof mql.removeEventListener === 'function') {
          mql.removeEventListener('change', handleChange);
        } else if (typeof mql.removeListener === 'function') {
          mql.removeListener(handleChange);
        }
      }
    };
  }, []);

  return isStandalonePWA;
}
