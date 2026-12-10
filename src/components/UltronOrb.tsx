import { motion } from 'motion/react';

export type OrbMode = 'idle' | 'thinking' | 'awaiting_approval' | 'connected' | 'listening' | 'speaking';

export function UltronOrb({
  mode = 'idle',
  size = 'md',
}: {
  mode?: OrbMode;
  size?: 'sm' | 'md';
}) {
  const dim = size === 'sm' ? 'w-14 h-14' : 'w-28 h-28';
  const ringColor =
    mode === 'awaiting_approval'
      ? 'border-amber-500/60'
      : mode === 'listening'
        ? 'border-cyan-400/80'
        : mode === 'speaking'
          ? 'border-emerald-400/75'
          : mode === 'thinking'
            ? 'border-red-500/80'
            : 'border-red-600/45';

  const coreGlow =
    mode === 'awaiting_approval'
      ? 'shadow-[0_0_32px_rgba(245,158,11,0.45)] bg-radial from-amber-400 via-amber-600 to-zinc-950'
      : mode === 'listening'
        ? 'shadow-[0_0_38px_rgba(34,211,238,0.6)] bg-radial from-cyan-400 via-red-600 to-zinc-950'
        : mode === 'speaking'
          ? 'shadow-[0_0_36px_rgba(16,185,129,0.5)] bg-radial from-emerald-400 via-red-700 to-zinc-950'
          : mode === 'thinking'
            ? 'shadow-[0_0_40px_rgba(239,68,68,0.65)] bg-radial from-red-400 via-red-600 to-zinc-950'
            : 'shadow-[0_0_28px_rgba(220,38,38,0.42)] bg-radial from-red-500 via-red-700 to-zinc-950';

  const fastOrb = mode === 'thinking' || mode === 'listening' || mode === 'speaking';

  return (
    <div className={`relative ${dim} flex items-center justify-center shrink-0 select-none`} aria-hidden="true">
      <motion.div
        className={`absolute inset-0 rounded-full border ${ringColor}`}
        animate={{ rotate: 360 }}
        transition={{ duration: fastOrb ? 4 : 14, repeat: Infinity, ease: 'linear' }}
        style={{ borderStyle: 'dashed' }}
      />
      <motion.div
        className="absolute inset-2 rounded-full border border-zinc-700/70"
        animate={{ rotate: -360 }}
        transition={{ duration: fastOrb ? 6 : 20, repeat: Infinity, ease: 'linear' }}
      />
      <motion.div
        className={`w-1/2 h-1/2 rounded-full border border-white/15 ${coreGlow}`}
        animate={
          mode === 'listening'
            ? { scale: [1, 1.18, 1] }
            : mode === 'speaking'
              ? { scale: [1, 1.14, 0.96, 1.1, 1] }
              : mode === 'thinking'
                ? { scale: [1, 1.12, 1] }
                : { scale: [1, 1.03, 1] }
        }
        transition={{ duration: fastOrb ? 1.0 : 3.4, repeat: Infinity, ease: 'easeInOut' }}
      />
      <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
        <div className="w-2 h-2 rounded-full bg-white/80" />
      </div>
    </div>
  );
}
