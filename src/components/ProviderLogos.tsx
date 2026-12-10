import type { AIProviderId } from '../shared/types';

export function ProviderLogo({ id, className = 'w-6 h-6' }: { id: AIProviderId; className?: string }) {
  if (id === 'gemini') {
    return (
      <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
        <path
          d="M12 2C12 7.523 16.477 12 22 12C16.477 12 12 16.477 12 22C12 16.477 7.523 12 2 12C7.523 12 12 7.523 12 2Z"
          fill="url(#gemini-grad)"
        />
        <defs>
          <linearGradient id="gemini-grad" x1="2" y1="2" x2="22" y2="22" gradientUnits="userSpaceOnUse">
            <stop stopColor="#60A5FA" />
            <stop offset="0.5" stopColor="#818CF8" />
            <stop offset="1" stopColor="#F472B6" />
          </linearGradient>
        </defs>
      </svg>
    );
  }
  if (id === 'openai') {
    return (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" className={className} aria-hidden="true">
        <path d="M12 3a4.5 4.5 0 0 1 4.16 2.78l2.14 1.24a4.5 4.5 0 0 1 1.65 6.14l-.01.02a4.5 4.5 0 0 1-1.64 5.98l-2.14 1.24a4.5 4.5 0 0 1-8.32 0L5.7 19.16a4.5 4.5 0 0 1-1.64-5.98l-.01-.02a4.5 4.5 0 0 1 1.65-6.14l2.14-1.24A4.5 4.5 0 0 1 12 3Z" />
        <circle cx="12" cy="12" r="2.6" />
      </svg>
    );
  }
  if (id === 'ollama') {
    return (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" className={className} aria-hidden="true">
        <rect x="4" y="6" width="16" height="12" rx="5" />
        <path d="M8.5 6V4.5a1.5 1.5 0 0 1 3 0V6M12.5 6V4.5a1.5 1.5 0 0 1 3 0V6" />
        <circle cx="9.5" cy="11.5" r="1" fill="currentColor" />
        <circle cx="14.5" cy="11.5" r="1" fill="currentColor" />
        <path d="M10 14.5c.6.6 3.4.6 4 0" strokeLinecap="round" />
      </svg>
    );
  }
  if (id === 'openrouter') {
    return (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" className={className} aria-hidden="true">
        <circle cx="6" cy="12" r="2.5" />
        <circle cx="18" cy="6" r="2.5" />
        <circle cx="18" cy="18" r="2.5" />
        <path d="M8.4 11L15.6 7M8.4 13L15.6 17" strokeLinecap="round" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
      <path
        d="M3 12c2.5-4.5 6.5-6.5 11.5-6.5 3 0 5.2 1.2 6.5 3.3-2.1-.6-4.2-.5-6.2.4-2.8 1.2-4.6 3.7-5 6.8C7 15.6 4.7 14 3 12Z"
        fill="#76B900"
      />
      <path
        d="M8.5 17.8c1.6-3.4 4.8-5.4 8.9-5.4 1.3 0 2.6.2 3.6.7-1.6 3.2-4.8 5.4-8.8 5.4-1.4 0-2.6-.3-3.7-.7Z"
        fill="#76B900"
        fillOpacity="0.65"
      />
    </svg>
  );
}

export function GoogleMark({ className = 'w-5 h-5' }: { className?: string }) {
  return (
    <svg viewBox="0 0 48 48" className={className} aria-hidden="true">
      <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
      <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
      <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
      <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
    </svg>
  );
}

export function GmailMark({ className = 'w-6 h-6' }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
      <rect x="2" y="4.5" width="20" height="15" rx="2.2" fill="#18181B" stroke="#3F3F46" />
      <path d="M3.5 6.5L12 13l8.5-6.5" stroke="#EA4335" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M3.5 18V7.2M20.5 18V7.2" stroke="#4285F4" strokeWidth="2.2" strokeLinecap="round" />
    </svg>
  );
}

export function GoogleCalendarMark({ className = 'w-6 h-6' }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
      <rect x="3" y="4" width="18" height="17" rx="2.5" fill="#18181B" stroke="#4285F4" strokeWidth="1.6" />
      <path d="M3 8.5h18" stroke="#34A853" strokeWidth="1.8" />
      <text x="12" y="16.5" textAnchor="middle" fill="#F4F4F5" fontSize="7" fontWeight="700" fontFamily="monospace">
        31
      </text>
    </svg>
  );
}

export function MicrosoftMark({ className = 'w-5 h-5' }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden="true">
      <rect x="2" y="2" width="9.2" height="9.2" fill="#F25022" />
      <rect x="12.8" y="2" width="9.2" height="9.2" fill="#7FBA00" />
      <rect x="2" y="12.8" width="9.2" height="9.2" fill="#00A4EF" />
      <rect x="12.8" y="12.8" width="9.2" height="9.2" fill="#FFB900" />
    </svg>
  );
}
