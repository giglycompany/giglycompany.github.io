import React, { useState, useEffect, useRef } from 'react';
import { motion } from 'motion/react';
import { Play, X, CheckCircle2, AlertCircle } from 'lucide-react';
import { triggerAdSenseRewardedBreak, getAdSenseClientId } from '../lib/adsense';

interface RewardedAdModalProps {
  isOpen: boolean;
  attemptedAction?: 'right' | 'up' | null;
  targetName?: string;
  onRewardEarned: () => void;
  onClose: () => void;
}

type AdModalStep = 'prompt' | 'loading' | 'fallback_ad' | 'dismissed' | 'rewarded';

const FALLBACK_AD_DURATION_SEC = 5;

export function RewardedAdModal({
  isOpen,
  attemptedAction,
  targetName,
  onRewardEarned,
  onClose,
}: RewardedAdModalProps) {
  const [step, setStep] = useState<AdModalStep>('prompt');
  const [secondsLeft, setSecondsLeft] = useState<number>(FALLBACK_AD_DURATION_SEC);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const rewardClaimedRef = useRef<boolean>(false);

  const hasLiveAdSense = Boolean(getAdSenseClientId());

  // Reset modal internal state when opened
  useEffect(() => {
    if (isOpen) {
      setStep('prompt');
      setSecondsLeft(FALLBACK_AD_DURATION_SEC);
      setStatusMessage(null);
      rewardClaimedRef.current = false;
    }
  }, [isOpen]);

  // Fallback rewarded ad 5-second countdown
  useEffect(() => {
    if (!isOpen || step !== 'fallback_ad') return;
    if (secondsLeft <= 0) return;

    const timer = setTimeout(() => {
      setSecondsLeft((prev) => Math.max(0, prev - 1));
    }, 1000);

    return () => clearTimeout(timer);
  }, [isOpen, step, secondsLeft]);

  if (!isOpen) return null;

  const handleGrantReward = () => {
    if (rewardClaimedRef.current) return;
    rewardClaimedRef.current = true;
    onRewardEarned();
    setStep('rewarded');
  };

  const handleStartAd = async () => {
    setStatusMessage(null);
    setStep('loading');

    const outcome = await triggerAdSenseRewardedBreak();

    if (outcome.status === 'rewarded') {
      handleGrantReward();
      return;
    }

    if (outcome.status === 'dismissed') {
      setStatusMessage('Watch the full ad to unlock more swipes.');
      setStep('dismissed');
      return;
    }

    // Fallback interactive test ad (used in preview or when AdSense has no fill / is blocked)
    setSecondsLeft(FALLBACK_AD_DURATION_SEC);
    setStep('fallback_ad');
  };

  const handleExitFallbackEarly = () => {
    setStatusMessage('Ad exited early. Watch all 5 seconds to unlock more swipes.');
    setStep('dismissed');
  };

  const progressPercent =
    ((FALLBACK_AD_DURATION_SEC - secondsLeft) / FALLBACK_AD_DURATION_SEC) * 100;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/65 backdrop-blur-sm select-none"
      role="dialog"
      aria-modal="true"
      aria-labelledby="rewarded-ad-title"
    >
      <motion.div
        initial={{ opacity: 0, scale: 0.94, y: 12 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.95, y: 8 }}
        transition={{ duration: 0.18, ease: 'easeOut' }}
        className="w-full max-w-[380px] bg-[#FFFCF5] border-[3px] border-black rounded-[26px] p-6 shadow-[8px_10px_0px_0px_#000] relative"
      >
        {/* Top Close Button (>= 44x44px hitbox, locked while ad countdown is running) */}
        {step !== 'loading' && step !== 'fallback_ad' && (
          <button
            type="button"
            onClick={onClose}
            aria-label="Close popup"
            className="absolute top-3.5 right-3.5 w-11 h-11 rounded-full bg-white border-[2px] border-black flex items-center justify-center shadow-[2px_2px_0px_0px_#000] hover:bg-[#FAF6EC] active:translate-y-[1px] transition-all cursor-pointer"
          >
            <X className="w-5 h-5 text-black stroke-[2.5]" />
          </button>
        )}

        {/* STEP 1: DIRECT "WATCH FOR SWIPES" PROMPT */}
        {step === 'prompt' && (
          <div>
            <div className="w-12 h-12 rounded-2xl bg-[#FFC629] border-[2.5px] border-black flex items-center justify-center shadow-[3px_3px_0px_0px_#000] mb-4">
              <Play className="w-6 h-6 text-black fill-black" />
            </div>

            <h2
              id="rewarded-ad-title"
              className="font-display font-[800] text-[22px] text-black leading-tight pr-10"
              style={{ textWrap: 'balance' }}
            >
              Watch for swipes
            </h2>

            <p className="text-[14px] text-[#3A3A3A] mt-2 leading-relaxed">
              {attemptedAction === 'up' && targetName ? (
                <>
                  Watch a short ad to unlock swipes and Super Like{' '}
                  <strong className="text-black">{targetName}</strong>.
                </>
              ) : attemptedAction === 'right' && targetName ? (
                <>
                  Watch a short ad to unlock swipes and Like{' '}
                  <strong className="text-black">{targetName}</strong>.
                </>
              ) : (
                'Watch a short ad to unlock more swipes and keep matching.'
              )}
            </p>

            {/* Action Stack (>= 48px primary, >= 44px secondary) */}
            <div className="mt-5 space-y-2.5">
              <button
                type="button"
                onClick={handleStartAd}
                className="w-full min-h-[48px] py-3 px-6 bg-[#FFC629] text-black font-display font-[800] text-[15px] rounded-full border-[2.5px] border-black shadow-[3px_4px_0px_0px_#000] hover:translate-y-[-1px] active:translate-y-[1px] transition-transform cursor-pointer flex items-center justify-center gap-2 whitespace-nowrap"
              >
                <Play className="w-4 h-4 fill-black text-black flex-shrink-0" />
                <span>Watch Ad for Swipes</span>
              </button>

              <button
                type="button"
                onClick={onClose}
                className="w-full min-h-[44px] py-2.5 px-5 bg-white text-black font-display font-bold text-[13.5px] rounded-full border-[2px] border-black hover:bg-[#FAF6EC] active:translate-y-[1px] transition-colors cursor-pointer"
              >
                Maybe Later
              </button>
            </div>
          </div>
        )}

        {/* STEP 2: LOADING LIVE ADSENSE BREAK */}
        {step === 'loading' && (
          <div className="py-8 flex flex-col items-center text-center">
            <div className="w-11 h-11 border-[3px] border-black border-t-[#FFC629] rounded-full animate-spin mb-4" />
            <h2
              id="rewarded-ad-title"
              className="font-display font-[800] text-[19px] text-black"
            >
              Loading ad
            </h2>
            <p className="text-[13.5px] text-[#6E6E6E] mt-1.5 max-w-[260px]">
              {hasLiveAdSense
                ? 'Connecting to Google AdSense...'
                : 'Preparing sponsor preview...'}
            </p>
          </div>
        )}

        {/* STEP 3: FALLBACK INTERACTIVE REWARDED AD PLAYER */}
        {step === 'fallback_ad' && (
          <div>
            <div className="flex items-center justify-between text-[12px] font-bold text-[#6E6E6E] mb-3">
              <span>Sponsored Preview</span>
              <span className="font-mono tabular-nums text-black font-extrabold">
                {secondsLeft > 0 ? `${secondsLeft}s remaining` : 'Ready'}
              </span>
            </div>

            <div className="bg-white border-[2.5px] border-black rounded-2xl p-5 shadow-[4px_4px_0px_0px_#000] text-center">
              <div className="font-display font-[800] text-[18px] text-black leading-snug">
                Grow faster on Gigly
              </div>
              <p className="text-[13px] text-[#4A4A4A] mt-1.5 leading-relaxed">
                {hasLiveAdSense
                  ? 'AdSense fallback active — live rewarded ads serve automatically once filled on your domain.'
                  : 'Test ad preview — configure your Google AdSense Publisher ID to serve live rewarded ads.'}
              </p>

              <div className="mt-4 w-full h-3 bg-[#ECE8DF] border-[1.5px] border-black rounded-full overflow-hidden">
                <div
                  className="h-full bg-[#FFC629] transition-all duration-700 ease-linear"
                  style={{ width: `${progressPercent}%` }}
                />
              </div>
            </div>

            <div className="mt-5 space-y-2.5">
              <button
                type="button"
                disabled={secondsLeft > 0}
                onClick={handleGrantReward}
                className="w-full min-h-[48px] py-3 px-6 bg-[#FFC629] text-black font-display font-[800] text-[15px] rounded-full border-[2.5px] border-black shadow-[3px_4px_0px_0px_#000] hover:translate-y-[-1px] active:translate-y-[1px] transition-all cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed flex items-center justify-center gap-2 tabular-nums"
              >
                {secondsLeft > 0 ? (
                  <span>Unlocking Swipes ({secondsLeft}s)</span>
                ) : (
                  <>
                    <CheckCircle2 className="w-4 h-4 text-black stroke-[2.5]" />
                    <span>Claim Swipes</span>
                  </>
                )}
              </button>

              {secondsLeft > 0 && (
                <button
                  type="button"
                  onClick={handleExitFallbackEarly}
                  className="w-full min-h-[44px] py-2 px-4 text-[13px] font-bold text-[#6E6E6E] hover:text-black transition-colors cursor-pointer"
                >
                  Exit early (no reward)
                </button>
              )}
            </div>
          </div>
        )}

        {/* STEP 4: DISMISSED EARLY */}
        {step === 'dismissed' && (
          <div>
            <div className="w-12 h-12 rounded-2xl bg-red-50 border-[2px] border-red-600 flex items-center justify-center mb-4">
              <AlertCircle className="w-6 h-6 text-red-700" />
            </div>

            <h2
              id="rewarded-ad-title"
              className="font-display font-[800] text-[20px] text-black pr-8"
            >
              Ad not completed
            </h2>
            <p className="text-[14px] text-[#3A3A3A] mt-2 leading-relaxed">
              {statusMessage || 'Watch the full ad to unlock more swipes.'}
            </p>

            <div className="mt-5 space-y-2.5">
              <button
                type="button"
                onClick={handleStartAd}
                className="w-full min-h-[48px] py-3 px-6 bg-[#FFC629] text-black font-display font-[800] text-[15px] rounded-full border-[2.5px] border-black shadow-[3px_4px_0px_0px_#000] hover:translate-y-[-1px] active:translate-y-[1px] transition-transform cursor-pointer flex items-center justify-center gap-2"
              >
                <Play className="w-4 h-4 fill-black text-black" />
                <span>Try Ad Again</span>
              </button>

              <button
                type="button"
                onClick={onClose}
                className="w-full min-h-[44px] py-2.5 px-5 bg-white text-black font-display font-bold text-[13.5px] rounded-full border-[2px] border-black hover:bg-[#FAF6EC] transition-colors cursor-pointer"
              >
                Back to Explore
              </button>
            </div>
          </div>
        )}

        {/* STEP 5: REWARD GRANTED */}
        {step === 'rewarded' && (
          <div className="text-center py-2">
            <div className="w-14 h-14 mx-auto rounded-full bg-[#EBF7EE] border-[2.5px] border-[#0D6832] flex items-center justify-center mb-4">
              <CheckCircle2 className="w-8 h-8 text-[#0D6832]" />
            </div>

            <h2
              id="rewarded-ad-title"
              className="font-display font-[800] text-[22px] text-black"
            >
              Swipes Unlocked!
            </h2>
            <p className="text-[14px] text-[#3A3A3A] mt-2 leading-relaxed">
              More swipes have been added. Pick up right where you left off.
            </p>

            <button
              type="button"
              onClick={onClose}
              className="mt-6 w-full min-h-[48px] py-3 px-6 bg-[#FFC629] text-black font-display font-[800] text-[15px] rounded-full border-[2.5px] border-black shadow-[3px_4px_0px_0px_#000] hover:translate-y-[-1px] active:translate-y-[1px] transition-transform cursor-pointer"
            >
              Continue Swiping
            </button>
          </div>
        )}
      </motion.div>
    </div>
  );
}
