declare global {
  interface Window {
    adsbygoogle?: any[];
    adBreak?: (config: AdBreakOptions) => void;
    adConfig?: (config: Record<string, unknown>) => void;
  }
}

interface PlacementInfo {
  breakType?: string;
  breakName?: string;
  breakFormat?: string;
  breakStatus?: string;
}

interface AdBreakOptions {
  type: 'reward' | 'start' | 'pause' | 'next' | 'browse';
  name: string;
  beforeReward?: (showAdFn: () => void) => void;
  beforeAd?: () => void;
  afterAd?: () => void;
  adViewed?: () => void;
  adDismissed?: () => void;
  adBreakDone?: (placementInfo: PlacementInfo) => void;
}

export interface RewardedAdOutcome {
  status: 'rewarded' | 'dismissed' | 'fallback';
  source: 'adsense' | 'fallback';
  reason?: string;
}

let scriptLoadPromise: Promise<boolean> | null = null;
let configInitialized = false;

export function getAdSenseClientId(): string {
  const envClient = (import.meta as any).env?.VITE_ADSENSE_CLIENT_ID;
  if (typeof envClient === 'string' && envClient.trim().startsWith('ca-pub-')) {
    return envClient.trim();
  }
  if (typeof document !== 'undefined') {
    const meta = document.querySelector('meta[name="google-adsense-account"]')?.getAttribute('content');
    if (meta && meta.trim().startsWith('ca-pub-')) {
      return meta.trim();
    }
    const existingScript = document.querySelector<HTMLScriptElement>(
      'script[src*="pagead2.googlesyndication.com/pagead/js/adsbygoogle.js"]'
    );
    if (existingScript?.src) {
      try {
        const parsed = new URL(existingScript.src);
        const clientParam = parsed.searchParams.get('client');
        if (clientParam && clientParam.startsWith('ca-pub-')) {
          return clientParam;
        }
      } catch {}
    }
  }
  return '';
}

function ensureAdPlacementStubs() {
  if (typeof window === 'undefined') return;
  window.adsbygoogle = window.adsbygoogle || [];
  if (typeof window.adBreak !== 'function') {
    window.adBreak = function (o: AdBreakOptions) {
      window.adsbygoogle!.push(o);
    };
  }
  if (typeof window.adConfig !== 'function') {
    window.adConfig = function (o: Record<string, unknown>) {
      window.adsbygoogle!.push(o);
    };
  }
}

export function initAdSenseScript(): Promise<boolean> {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return Promise.resolve(false);
  }

  ensureAdPlacementStubs();

  const clientId = getAdSenseClientId();
  const existingScript = document.querySelector<HTMLScriptElement>(
    'script[src*="pagead2.googlesyndication.com/pagead/js/adsbygoogle.js"]'
  );

  if (!clientId && !existingScript) {
    return Promise.resolve(false);
  }

  if (scriptLoadPromise) {
    return scriptLoadPromise;
  }

  scriptLoadPromise = new Promise<boolean>((resolve) => {
    const finalize = (ok: boolean) => {
      if (ok && !configInitialized && typeof window.adConfig === 'function') {
        configInitialized = true;
        try {
          window.adConfig({
            preloadAdBreaks: 'on',
            sound: 'on',
          });
        } catch {}
      }
      resolve(ok);
    };

    if (existingScript) {
      finalize(true);
      return;
    }

    const script = document.createElement('script');
    script.async = true;
    script.crossOrigin = 'anonymous';
    script.src = `https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=${encodeURIComponent(clientId)}`;
    script.setAttribute('data-ad-frequency-hint', '30s');
    script.onload = () => finalize(true);
    script.onerror = () => finalize(false);
    document.head.appendChild(script);
  });

  return scriptLoadPromise;
}

/**
 * Triggers Google AdSense Ad Placement rewarded ad (adBreak type: 'reward').
 * If AdSense has no fill, is blocked, or is unconfigured in preview,
 * cleanly returns `{ status: 'fallback' }` so the UI can run the 5s test ad fallback.
 */
export async function triggerAdSenseRewardedBreak(): Promise<RewardedAdOutcome> {
  const ready = await initAdSenseScript();
  if (!ready || typeof window === 'undefined' || typeof window.adBreak !== 'function') {
    return {
      status: 'fallback',
      source: 'fallback',
      reason: 'adsense_not_configured',
    };
  }

  return new Promise<RewardedAdOutcome>((resolve) => {
    let settled = false;
    let wasViewed = false;
    let wasDismissed = false;
    let adDisplayed = false;

    const finish = (outcome: RewardedAdOutcome) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutId);
      resolve(outcome);
    };

    // Guard against ad blockers or silent stalls before an ad opens
    const timeoutId = setTimeout(() => {
      if (!adDisplayed) {
        finish({
          status: 'fallback',
          source: 'fallback',
          reason: 'timeout_or_blocked',
        });
      }
    }, 3500);

    try {
      window.adBreak!({
        type: 'reward',
        name: 'unlock_5_swipes',
        beforeReward: (showAdFn) => {
          clearTimeout(timeoutId);
          adDisplayed = true;
          try {
            showAdFn();
          } catch {
            finish({
              status: 'fallback',
              source: 'fallback',
              reason: 'show_ad_failed',
            });
          }
        },
        beforeAd: () => {
          clearTimeout(timeoutId);
          adDisplayed = true;
        },
        adViewed: () => {
          wasViewed = true;
        },
        adDismissed: () => {
          wasDismissed = true;
        },
        afterAd: () => {
          if (wasViewed) {
            finish({ status: 'rewarded', source: 'adsense' });
          } else if (wasDismissed) {
            finish({ status: 'dismissed', source: 'adsense', reason: 'user_dismissed' });
          }
        },
        adBreakDone: (placementInfo) => {
          if (wasViewed || placementInfo?.breakStatus === 'viewed') {
            finish({ status: 'rewarded', source: 'adsense' });
            return;
          }
          if (wasDismissed || placementInfo?.breakStatus === 'dismissed') {
            finish({ status: 'dismissed', source: 'adsense', reason: 'user_dismissed' });
            return;
          }
          finish({
            status: 'fallback',
            source: 'fallback',
            reason: placementInfo?.breakStatus || 'no_ad_fill',
          });
        },
      });
    } catch {
      finish({
        status: 'fallback',
        source: 'fallback',
        reason: 'adbreak_exception',
      });
    }
  });
}
