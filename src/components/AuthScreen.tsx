import React, { useState, useEffect } from 'react';
import { motion } from 'motion/react';
import {
  ArrowLeft,
  ShieldCheck,
  Mail,
  Copy,
  Check,
  ExternalLink,
  AlertTriangle,
  X,
  RefreshCw,
} from 'lucide-react';
import {
  auth,
  signInWithGoogle,
  loginOrRegisterAccount,
  checkEmailAlreadyRegistered,
  saveActiveUserSession,
  AuthUserSession,
} from '../lib/firebase';
import firebaseConfig from '../../firebase-applet-config.json';
import { sendPasswordResetEmail } from 'firebase/auth';
import { GiglyLogo } from './GiglyLogo';

interface AuthScreenProps {
  onSuccess: (session?: AuthUserSession) => Promise<void> | void;
  onAdminClick: () => void;
  onBackToStartup: () => void;
  sessionNotice?: string | null;
  onDismissSessionNotice?: () => void;
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export function AuthScreen({
  onSuccess,
  onAdminClick,
  onBackToStartup,
  sessionNotice,
  onDismissSessionNotice,
}: AuthScreenProps) {
  const [tab, setTab] = useState<'login' | 'signup'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [unauthorizedDomain, setUnauthorizedDomain] = useState<string | null>(null);
  const [copiedDomain, setCopiedDomain] = useState(false);

  // Mandatory Email OTP Verification state (Sign up)
  const [otpStep, setOtpStep] = useState(false);
  const [otpCode, setOtpCode] = useState('');
  const [resendCooldown, setResendCooldown] = useState(0);
  const [previewInboxOtp, setPreviewInboxOtp] = useState<string | null>(null);
  const [copiedPreviewOtp, setCopiedPreviewOtp] = useState(false);

  useEffect(() => {
    if (resendCooldown <= 0) return;
    const timer = setInterval(() => {
      setResendCooldown((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => clearInterval(timer);
  }, [resendCooldown]);

  const resetOtpState = () => {
    setOtpStep(false);
    setOtpCode('');
    setResendCooldown(0);
    setPreviewInboxOtp(null);
    setCopiedPreviewOtp(false);
  };

  const requestSignupOtp = async (cleanEmail: string) => {
    const resp = await fetch('/api/auth/send-otp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: cleanEmail, purpose: 'signup' }),
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok || !data?.sent) {
      throw new Error(data?.error || 'Could not send verification code. Please try again.');
    }

    setOtpStep(true);
    setOtpCode('');
    setResendCooldown(typeof data.cooldownSeconds === 'number' ? data.cooldownSeconds : 30);
    setPreviewInboxOtp(data.deliveryMode === 'preview' && data.previewCode ? data.previewCode : null);
    setSuccessMsg(
      data.deliveryMode === 'email'
        ? `A 6-digit verification code was sent to ${cleanEmail}.`
        : `Verification code generated for ${cleanEmail}.`
    );
  };

  const handleAuth = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccessMsg(null);

    const cleanEmail = email.trim().toLowerCase();
    const cleanPassword = password.trim();

    if (!cleanEmail || !cleanPassword) {
      setError('Please enter your email and password.');
      return;
    }
    if (!EMAIL_PATTERN.test(cleanEmail)) {
      setError('Please enter a valid email address.');
      return;
    }
    if (cleanPassword.length < 6) {
      setError('Password must be at least 6 characters.');
      return;
    }

    setLoading(true);
    try {
      if (tab === 'signup') {
        // Check if account already exists BEFORE sending OTP
        const alreadyExists = await checkEmailAlreadyRegistered(cleanEmail);
        if (alreadyExists) {
          setError('This email is already registered. Switch to the Log in tab to continue.');
          return;
        }

        // Send mandatory OTP — DO NOT create account yet!
        await requestSignupOtp(cleanEmail);
        return;
      }

      // Log in flow for existing accounts
      const session = await loginOrRegisterAccount(cleanEmail, cleanPassword, 'login');

      if (cleanEmail === 'giglycompany@gmail.com') {
        sessionStorage.setItem('gigly_admin_session', 'true');
        onAdminClick();
        return;
      }

      await onSuccess(session);
    } catch (err: any) {
      console.warn('Auth notice:', err);
      setError(err?.message || 'Authentication error.');
    } finally {
      setLoading(false);
    }
  };

  const handleVerifyOtpAndSignup = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccessMsg(null);

    const cleanEmail = email.trim().toLowerCase();
    const cleanPassword = password.trim();
    const cleanOtp = otpCode.trim();

    if (!/^\d{6}$/.test(cleanOtp)) {
      setError('Please enter the 6-digit verification code sent to your email.');
      return;
    }

    setLoading(true);
    try {
      // 1. Verify OTP on backend and obtain single-use verificationToken
      const verifyResp = await fetch('/api/auth/verify-otp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: cleanEmail,
          otp: cleanOtp,
          purpose: 'signup',
        }),
      });
      const verifyData = await verifyResp.json().catch(() => ({}));
      if (!verifyResp.ok || !verifyData?.verified || !verifyData?.verificationToken) {
        throw new Error(verifyData?.error || 'Verification failed. Please check the code and try again.');
      }

      // 2. ONLY AFTER OTP verification succeeds: create the user account
      const session = await loginOrRegisterAccount(
        cleanEmail,
        cleanPassword,
        'signup',
        verifyData.verificationToken
      );

      if (cleanEmail === 'giglycompany@gmail.com') {
        sessionStorage.setItem('gigly_admin_session', 'true');
        onAdminClick();
        return;
      }

      await onSuccess(session);
    } catch (err: any) {
      console.warn('OTP verification notice:', err);
      setError(err?.message || 'Verification failed. Your account has not been created.');
    } finally {
      setLoading(false);
    }
  };

  const handleResendOtp = async () => {
    if (resendCooldown > 0 || loading) return;
    setError(null);
    setSuccessMsg(null);
    setLoading(true);
    try {
      await requestSignupOtp(email.trim().toLowerCase());
    } catch (err: any) {
      setError(err?.message || 'Failed to resend verification code.');
    } finally {
      setLoading(false);
    }
  };

  const handleGoogleAuth = async () => {
    setLoading(true);
    setError(null);
    setUnauthorizedDomain(null);
    try {
      const result = await signInWithGoogle();
      if (result && result.user) {
        const cleanEmail = result.user.email?.toLowerCase() || '';
        const session = saveActiveUserSession({
          uid: result.user.uid,
          email: cleanEmail,
          displayName: result.user.displayName || cleanEmail.split('@')[0],
          isNewUser: false,
        });

        if (cleanEmail === 'giglycompany@gmail.com') {
          sessionStorage.setItem('gigly_admin_session', 'true');
          onAdminClick();
          return;
        }

        await onSuccess(session);
      }
    } catch (err: any) {
      console.warn('Firebase Google sign-in notice:', err?.code || err);
      if (err.code === 'auth/popup-closed-by-user') {
        setError('Sign-in popup was closed before completing. Please try again.');
      } else if (err.code === 'auth/unauthorized-domain') {
        const host = typeof window !== 'undefined' ? window.location.hostname : '';
        setUnauthorizedDomain(host || 'current-domain');
      } else if (err.code === 'auth/operation-not-allowed') {
        setError('Google sign-in provider is disabled in your Firebase console.');
      } else {
        setError(err.message || 'Google authentication failed.');
      }
    } finally {
      setLoading(false);
    }
  };

  const handleForgot = async () => {
    if (!email) {
      setError('Enter your email address first, then click "Forgot password?".');
      return;
    }
    setError(null);
    try {
      await sendPasswordResetEmail(auth, email.trim());
      setSuccessMsg(`Password reset link sent to ${email}.`);
    } catch (err: any) {
      setSuccessMsg(`Password reset request processed for ${email}.`);
    }
  };

  return (
    <motion.div
      initial={{ opacity: 0, y: 15 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -15 }}
      className="relative w-full max-w-[440px] min-h-[640px] h-[100dvh] flex flex-col justify-between p-6 overflow-y-auto bg-[#FFFCF5] select-none"
    >
      {/* Top Bar */}
      <div className="flex items-center justify-between w-full mb-4">
        <button
          onClick={() => {
            if (otpStep) {
              resetOtpState();
              setError(null);
              setSuccessMsg(null);
            } else {
              onBackToStartup();
            }
          }}
          className="w-10 h-10 rounded-full border-2 border-black bg-white flex items-center justify-center cursor-pointer shadow-[2px_3px_0px_0px_#000] hover:translate-y-[-1px] transition-transform"
        >
          <ArrowLeft className="w-5 h-5 text-black" />
        </button>
        <GiglyLogo size="md" />
        <div className="w-10" />
      </div>

      {/* Main Card */}
      <div className="bg-white border-[3px] border-black rounded-[26px] p-6 shadow-[6px_8px_0px_0px_#000] my-auto">
        {/* Switcher Tabs */}
        <div className="flex gap-1.5 bg-[#FFFCF5] border-[2.5px] border-black rounded-full p-1 mb-5">
          <button
            type="button"
            onClick={() => {
              setTab('login');
              resetOtpState();
              setError(null);
              setSuccessMsg(null);
            }}
            className={`flex-1 py-2 font-display font-bold text-[13px] rounded-full transition-colors cursor-pointer ${
              tab === 'login' ? 'bg-[#FFC629] text-black shadow-[1px_2px_0px_0px_#000]' : 'text-[#6E6E6E]'
            }`}
          >
            Log in
          </button>
          <button
            type="button"
            onClick={() => {
              setTab('signup');
              resetOtpState();
              setError(null);
              setSuccessMsg(null);
            }}
            className={`flex-1 py-2 font-display font-bold text-[13px] rounded-full transition-colors cursor-pointer ${
              tab === 'signup' ? 'bg-[#FFC629] text-black shadow-[1px_2px_0px_0px_#000]' : 'text-[#6E6E6E]'
            }`}
          >
            Sign up
          </button>
        </div>

        {/* OTP VERIFICATION STEP (MANDATORY BEFORE ACCOUNT CREATION) */}
        {tab === 'signup' && otpStep ? (
          <div>
            <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[#FFC629] border-[2px] border-black text-[10.5px] font-black uppercase tracking-wider mb-3 shadow-[2px_2px_0px_0px_#000]">
              <ShieldCheck className="w-3.5 h-3.5 text-black" />
              <span>Mandatory Email OTP</span>
            </div>

            <h2 className="font-display font-[800] text-[22px] text-black leading-tight">
              Verify your email
            </h2>
            <p className="text-[12.5px] font-semibold text-[#6E6E6E] mt-1.5 mb-4 leading-relaxed">
              Enter the 6-digit code sent to{' '}
              <span className="text-black font-extrabold break-all">{email.trim().toLowerCase()}</span>.
              Your account will not be created until this email is verified.
            </p>

            {error && (
              <div className="p-3 mb-3.5 rounded-xl bg-red-50 border-[1.5px] border-red-400 text-red-700 text-[12px] font-semibold">
                {error}
              </div>
            )}
            {successMsg && (
              <div className="p-3 mb-3.5 rounded-xl bg-green-50 border-[1.5px] border-green-500 text-green-700 text-[12px] font-semibold">
                {successMsg}
              </div>
            )}

            {/* Preview Email Inbox Banner (shown only when SMTP/Resend secrets are not set in dev preview) */}
            {previewInboxOtp && (
              <div className="mb-4 p-3.5 rounded-2xl bg-[#FFF9E6] border-[2px] border-black shadow-[3px_3px_0px_0px_#000]">
                <div className="flex items-center justify-between gap-2 mb-1">
                  <div className="flex items-center gap-1.5 text-[11px] font-black uppercase tracking-wide text-black">
                    <Mail className="w-3.5 h-3.5 text-black" />
                    <span>Preview Email Inbox</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      if (navigator.clipboard) {
                        navigator.clipboard.writeText(previewInboxOtp);
                        setCopiedPreviewOtp(true);
                        setTimeout(() => setCopiedPreviewOtp(false), 2000);
                      }
                    }}
                    className="px-2 py-0.5 bg-white border-[1.5px] border-black rounded-lg text-[10.5px] font-bold text-black flex items-center gap-1 cursor-pointer hover:bg-[#FFC629] transition-colors"
                  >
                    {copiedPreviewOtp ? (
                      <>
                        <Check className="w-3 h-3 text-green-700" />
                        <span>Copied</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-3 h-3" />
                        <span>Copy OTP</span>
                      </>
                    )}
                  </button>
                </div>
                <p className="text-[11px] font-medium text-[#555] leading-snug mb-1.5">
                  No SMTP/Resend secret is configured yet. Use this verification code to test signup:
                </p>
                <div className="font-mono font-black text-[22px] tracking-[0.28em] text-black text-center bg-white border-[1.5px] border-black rounded-xl py-1.5 select-all">
                  {previewInboxOtp}
                </div>
              </div>
            )}

            <form onSubmit={handleVerifyOtpAndSignup} className="space-y-4">
              <div>
                <label className="block text-[11px] font-bold uppercase tracking-wider text-[#6E6E6E] mb-1.5">
                  6-Digit Verification Code
                </label>
                <input
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  autoFocus
                  value={otpCode}
                  onChange={(e) => setOtpCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  placeholder="000000"
                  className="w-full px-4 py-3 bg-[#FFFCF5] border-[2.5px] border-black rounded-xl text-center font-mono font-black text-[24px] tracking-[0.35em] text-black focus:outline-none focus:ring-2 focus:ring-[#FFC629]"
                />
              </div>

              <button
                type="submit"
                disabled={loading || otpCode.length !== 6}
                className="w-full py-3.5 bg-[#FFC629] text-black font-display font-[800] text-[15px] rounded-full border-[2.5px] border-black cursor-pointer shadow-[3px_4px_0px_0px_#000] hover:translate-y-[-1px] active:translate-y-[1px] transition-transform disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2"
              >
                {loading ? (
                  <>
                    <span className="w-4 h-4 border-2 border-black border-t-transparent rounded-full animate-spin" />
                    <span>Verifying & creating account...</span>
                  </>
                ) : (
                  <span>Verify & Create Account</span>
                )}
              </button>

              <div className="flex items-center justify-between pt-1 text-[12px]">
                <button
                  type="button"
                  onClick={() => {
                    resetOtpState();
                    setError(null);
                    setSuccessMsg(null);
                  }}
                  className="font-bold text-[#6E6E6E] hover:text-black underline cursor-pointer"
                >
                  Change email
                </button>

                <button
                  type="button"
                  disabled={resendCooldown > 0 || loading}
                  onClick={handleResendOtp}
                  className="font-bold text-black hover:underline disabled:text-[#8E8E8E] disabled:no-underline cursor-pointer disabled:cursor-not-allowed flex items-center gap-1"
                >
                  <RefreshCw className="w-3 h-3" />
                  <span>
                    {resendCooldown > 0 ? `Resend in ${resendCooldown}s` : 'Resend OTP'}
                  </span>
                </button>
              </div>
            </form>
          </div>
        ) : (
          <>
            {/* Title */}
            <h2 className="font-display font-[800] text-[24px] text-black">
              {tab === 'login' ? 'Welcome back' : 'Create your account'}
            </h2>
            <p className="text-[13px] font-semibold text-[#6E6E6E] mt-1 mb-5">
              {tab === 'login'
                ? 'Log in to start swiping gigs and talent.'
                : 'Email OTP verification is required before account creation.'}
            </p>

            {/* Alerts */}
            {unauthorizedDomain && (
              <div className="p-3.5 mb-4 rounded-2xl bg-[#FFF9E6] border-2 border-black shadow-[3px_3px_0px_0px_#000] text-black">
                <div className="flex items-start justify-between gap-2 mb-1.5">
                  <div className="flex items-center gap-1.5 font-display font-bold text-[13px] text-amber-950">
                    <AlertTriangle className="w-4 h-4 text-amber-600 flex-shrink-0" />
                    <span>Authorize Domain in Firebase</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setUnauthorizedDomain(null)}
                    className="text-[#6E6E6E] hover:text-black p-0.5 cursor-pointer"
                    title="Dismiss"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
                <p className="text-[12px] text-[#4A4740] leading-relaxed mb-2.5">
                  Firebase OAuth requires your current app domain to be added to Authorized Domains in the Firebase Console:
                </p>

                <div className="flex items-center gap-2 mb-3 bg-white p-2 rounded-xl border border-black/20">
                  <code className="text-[11px] font-mono font-semibold text-black truncate flex-1 select-all">
                    {unauthorizedDomain}
                  </code>
                  <button
                    type="button"
                    onClick={() => {
                      if (navigator.clipboard) {
                        navigator.clipboard.writeText(unauthorizedDomain);
                        setCopiedDomain(true);
                        setTimeout(() => setCopiedDomain(false), 2500);
                      }
                    }}
                    className="px-2.5 py-1 bg-[#FFC629] text-black text-[11px] font-bold rounded-lg border border-black flex items-center gap-1 hover:bg-[#FFB700] transition-colors cursor-pointer flex-shrink-0"
                  >
                    {copiedDomain ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-green-700" />
                        <span>Copied!</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" />
                        <span>Copy</span>
                      </>
                    )}
                  </button>
                </div>

                <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 mb-2">
                  <a
                    href={`https://console.firebase.google.com/project/${firebaseConfig.projectId}/authentication/settings`}
                    target="_blank"
                    rel="noreferrer"
                    className="py-1.5 px-3 bg-black text-white text-[11px] font-bold rounded-xl flex items-center justify-center gap-1.5 hover:bg-[#222] transition-colors text-center"
                  >
                    <span>Open Firebase Console</span>
                    <ExternalLink className="w-3 h-3" />
                  </a>
                  <button
                    type="button"
                    onClick={() => setUnauthorizedDomain(null)}
                    className="py-1.5 px-3 bg-white text-black text-[11px] font-bold rounded-xl border border-black hover:bg-neutral-100 transition-colors text-center cursor-pointer"
                  >
                    Use Email & OTP
                  </button>
                </div>
              </div>
            )}

            {sessionNotice && !error && (
              <div className="p-3 mb-4 rounded-xl bg-[#FFF9E6] border-[1.5px] border-black text-black text-[12px] font-semibold flex items-start justify-between gap-2 shadow-[2px_2px_0px_0px_#000]">
                <span>{sessionNotice}</span>
                {onDismissSessionNotice && (
                  <button
                    type="button"
                    onClick={onDismissSessionNotice}
                    className="text-black/70 hover:text-black cursor-pointer flex-shrink-0"
                    title="Dismiss"
                  >
                    <X className="w-4 h-4" />
                  </button>
                )}
              </div>
            )}

            {error && (
              <div className="p-3 mb-4 rounded-xl bg-red-50 border-[1.5px] border-red-400 text-red-700 text-[12px] font-semibold">
                {error}
              </div>
            )}
            {successMsg && (
              <div className="p-3 mb-4 rounded-xl bg-green-50 border-[1.5px] border-green-500 text-green-700 text-[12px] font-semibold">
                {successMsg}
              </div>
            )}

            {/* Social Login: Google */}
            <div className="space-y-2.5">
              <button
                type="button"
                disabled={loading}
                onClick={handleGoogleAuth}
                className="w-full py-3 px-4 flex items-center justify-center gap-3 bg-white border-[2.5px] border-black rounded-full font-display font-bold text-[14px] shadow-[3px_4px_0px_0px_#000] hover:translate-y-[-1px] active:translate-y-[1px] transition-transform cursor-pointer disabled:opacity-60"
              >
                <svg className="w-5 h-5 flex-shrink-0" viewBox="0 0 48 48">
                  <path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.3 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.1 8 3l5.7-5.7C34.5 6.1 29.5 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.7-.4-3.5z"/>
                  <path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.6 15.9 18.9 13 24 13c3.1 0 5.8 1.1 8 3l5.7-5.7C34.5 6.1 29.5 4 24 4c-7.6 0-14.1 4.3-17.7 10.7z"/>
                  <path fill="#4CAF50" d="M24 44c5.4 0 10.3-2.1 14-5.5l-6.5-5.4C29.4 34.9 26.9 36 24 36c-5.3 0-9.7-3.4-11.3-8.1l-6.5 5C9.8 39.6 16.3 44 24 44z"/>
                  <path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-1 2.9-3 5.3-5.7 6.9l6.5 5.4C39.9 37.6 44 31.6 44 24c0-1.3-.1-2.7-.4-3.5z"/>
                </svg>
                <span className="leading-none">Continue with Google</span>
              </button>
            </div>

            {/* Divider */}
            <div className="flex items-center gap-3 my-4">
              <div className="flex-1 h-[1.5px] bg-black/10" />
              <span className="text-[11px] font-bold uppercase text-[#6E6E6E] tracking-wider">or email</span>
              <div className="flex-1 h-[1.5px] bg-black/10" />
            </div>

            {/* Form */}
            <form onSubmit={handleAuth} className="space-y-3">
              <div>
                <label className="block text-[11px] font-bold uppercase tracking-wider text-[#6E6E6E] mb-1.5">
                  Email
                </label>
                <div className="relative">
                  <input
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="you@example.com"
                    className="w-full px-4 py-2.5 bg-[#FFFCF5] border-[2px] border-black rounded-xl text-[14px] font-medium focus:outline-none focus:ring-2 focus:ring-[#FFC629]"
                  />
                </div>
              </div>

              <div>
                <label className="block text-[11px] font-bold uppercase tracking-wider text-[#6E6E6E] mb-1.5">
                  Password
                </label>
                <div className="relative">
                  <input
                    type="password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="••••••••"
                    className="w-full px-4 py-2.5 bg-[#FFFCF5] border-[2px] border-black rounded-xl text-[14px] font-medium focus:outline-none focus:ring-2 focus:ring-[#FFC629]"
                  />
                </div>
              </div>

              {tab === 'login' && (
                <div className="text-right">
                  <button
                    type="button"
                    onClick={handleForgot}
                    className="text-[11px] font-bold text-[#6E6E6E] underline hover:text-black cursor-pointer"
                  >
                    Forgot password?
                  </button>
                </div>
              )}

              <button
                type="submit"
                disabled={loading}
                className="w-full py-3.5 bg-[#FFC629] text-black font-display font-[800] text-[15px] rounded-full border-[2.5px] border-black cursor-pointer shadow-[3px_4px_0px_0px_#000] hover:translate-y-[-1px] active:translate-y-[1px] transition-transform mt-2 disabled:opacity-75 flex items-center justify-center gap-2"
              >
                {loading ? (
                  <>
                    <span className="w-4 h-4 border-2 border-black border-t-transparent rounded-full animate-spin" />
                    <span>{tab === 'login' ? 'Logging in...' : 'Sending OTP...'}</span>
                  </>
                ) : (
                  <span>{tab === 'login' ? 'Log in' : 'Send Email OTP & Continue'}</span>
                )}
              </button>
            </form>
          </>
        )}
      </div>

      {/* Footer */}
      <div className="text-center pt-3 pb-1 text-[11px] font-semibold text-[#8E8E8E]">
        <span>Gigly · Network</span>
      </div>
    </motion.div>
  );
}
