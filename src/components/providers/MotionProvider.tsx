'use client';

import { LazyMotion, domAnimation } from 'framer-motion';

// Components import `m as motion` (see codebase convention); LazyMotion supplies
// only the DOM animation features they use, so the full framer-motion bundle
// (drag, layout animations, ...) is never shipped.
export function MotionProvider({ children }: { children: React.ReactNode }) {
  return <LazyMotion features={domAnimation}>{children}</LazyMotion>;
}
