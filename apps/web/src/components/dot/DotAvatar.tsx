// oxlint-disable t3code/no-untranslated-copy -- Fork-only feature, English only.
import { useId, useState } from "react";

import { cn } from "../../lib/utils";
import { dotHue, type DotMood } from "./dot.logic";

const INK = "#1f1d2b";
const BLUSH = "#fb7185";

/** The dot's face. Subtle life animations per mood, always respecting reduced motion. */
export function DotAvatar(props: {
  readonly hue: string;
  readonly mood: DotMood;
  readonly size?: number;
  readonly className?: string;
  readonly title?: string;
  /** Enables a playful squish bounce when clicked (e.g. header avatar). */
  readonly interactive?: boolean;
}) {
  const id = useId().replace(/:/g, "");
  const hue = dotHue(props.hue);
  const size = props.size ?? 32;
  const muted = props.mood === "paused" || props.mood === "egg";
  const [pokeSeq, setPokeSeq] = useState(0);

  const svg = (
    <svg
      viewBox="0 0 64 64"
      width={size}
      height={size}
      role="img"
      aria-label={props.title ?? props.mood}
      className={cn("shrink-0 overflow-visible", props.className)}
    >
      <defs>
        <radialGradient id={`${id}-body`} cx="38%" cy="32%" r="75%">
          <stop offset="0%" stopColor={hue.from} />
          <stop offset="100%" stopColor={hue.to} />
        </radialGradient>
        <style>{`
          @keyframes dot-bob { 0%, 100% { transform: translateY(0) } 50% { transform: translateY(-2.5px) } }
          @keyframes dot-blink { 0%, 92%, 100% { transform: scaleY(1) } 96% { transform: scaleY(0.12) } }
          @keyframes dot-twinkle { 0%, 100% { transform: scale(1) rotate(0deg); opacity: 1 } 50% { transform: scale(0.76) rotate(12deg); opacity: 0.65 } }
          @keyframes dot-zzz { 0%, 100% { transform: translate(0, 0); opacity: 0.55 } 50% { transform: translate(1.2px, -2px); opacity: 1 } }
          @keyframes dot-alert-halo { 0%, 100% { transform: scale(1); opacity: 0.38 } 50% { transform: scale(1.28); opacity: 0 } }
          @keyframes dot-poke { 0% { transform: scale(1, 1) } 28% { transform: scale(1.16, 0.84) translateY(2px) } 60% { transform: scale(0.94, 1.08) translateY(-2px) } 100% { transform: scale(1, 1) } }
          @media (prefers-reduced-motion: no-preference) {
            .dot-bob-${id} { animation: dot-bob 1.4s ease-in-out infinite; transform-box: fill-box; }
            .dot-blink-${id} { animation: dot-blink 5.8s ease-in-out infinite; transform-origin: 32px 32px; }
            .dot-twinkle-${id} { animation: dot-twinkle 3.2s ease-in-out infinite; transform-origin: 54px 11px; }
            .dot-zzz-${id} { animation: dot-zzz 3s ease-in-out infinite; }
            .dot-halo-${id} { animation: dot-alert-halo 2.2s ease-out infinite; transform-origin: 53px 11px; }
            .dot-poke-${id} { animation: dot-poke 380ms cubic-bezier(0.22, 1.35, 0.36, 1); transform-origin: 32px 46px; }
          }
        `}</style>
      </defs>
      <g key={pokeSeq} className={pokeSeq > 0 ? `dot-poke-${id}` : undefined}>
        <g
          className={props.mood === "working" ? `dot-bob-${id}` : undefined}
          opacity={muted ? 0.72 : 1}
        >
          {props.mood === "egg" ? (
            <Egg gradient={`url(#${id}-body)`} />
          ) : (
            <>
              <ellipse cx="32" cy="58" rx="16" ry="2.5" fill={INK} opacity="0.12" />
              <circle cx="32" cy="33" r="24" fill={`url(#${id}-body)`} />
              <ellipse
                className="text-white"
                cx="24"
                cy="21"
                rx="7"
                ry="4"
                fill="currentColor"
                opacity="0.35"
              />
              <Face mood={props.mood} blinkClass={`dot-blink-${id}`} />
            </>
          )}
        </g>
        <Extras
          mood={props.mood}
          twinkleClass={`dot-twinkle-${id}`}
          zzzClass={`dot-zzz-${id}`}
          haloClass={`dot-halo-${id}`}
        />
      </g>
    </svg>
  );

  if (!props.interactive) return svg;
  return (
    <button
      type="button"
      data-slot="dot-avatar-poke"
      aria-label={props.title ? `Poke ${props.title}` : "Poke avatar"}
      onClick={() => setPokeSeq((seq) => seq + 1)}
      className="inline-flex shrink-0 cursor-pointer rounded-full p-0 outline-hidden [-webkit-app-region:no-drag] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
    >
      {svg}
    </button>
  );
}

function Egg(props: { readonly gradient: string }) {
  return (
    <>
      <ellipse cx="32" cy="58" rx="14" ry="2.5" fill={INK} opacity="0.12" />
      <path
        d="M32 8 C18 8 12 30 12 40 C12 51 21 57 32 57 C43 57 52 51 52 40 C52 30 46 8 32 8 Z"
        fill={props.gradient}
      />
      <path
        className="text-white"
        d="M14 36 L21 31 L26 37 L32 31 L38 37 L43 31 L50 36"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
        opacity="0.8"
      />
      <ellipse
        className="text-white"
        cx="25"
        cy="20"
        rx="5"
        ry="3"
        fill="currentColor"
        opacity="0.35"
      />
    </>
  );
}

function Face(props: { readonly mood: DotMood; readonly blinkClass: string }) {
  const stroke = { stroke: INK, strokeWidth: 2.6, strokeLinecap: "round", fill: "none" } as const;
  switch (props.mood) {
    case "sleeping":
      return (
        <>
          <path d="M19 34 q4.5 3.5 9 0" {...stroke} />
          <path d="M36 34 q4.5 3.5 9 0" {...stroke} />
          <ellipse cx="32" cy="43" rx="2" ry="1.6" fill={INK} opacity="0.7" />
        </>
      );
    case "working":
      return (
        <>
          <g className={props.blinkClass}>
            <OpenEye cx={24} cy={32} look={[1.6, -1]} />
            <OpenEye cx={40} cy={32} look={[1.6, -1]} />
          </g>
          <path d="M28 43 h8" {...stroke} />
        </>
      );
    case "needsYou":
      return (
        <>
          <path d="M18 24 l7 -2" {...stroke} strokeWidth={2.2} />
          <path d="M46 24 l-7 -2" {...stroke} strokeWidth={2.2} />
          <g className={props.blinkClass}>
            <OpenEye cx={24} cy={32} r={5.2} look={[0, 0]} />
            <OpenEye cx={40} cy={32} r={5.2} look={[0, 0]} />
          </g>
          <ellipse cx="32" cy="44" rx="2.8" ry="3.2" fill={INK} />
        </>
      );
    case "happy":
      return (
        <>
          <g className={props.blinkClass}>
            <path d="M19 34 q4.5 -5 9 0" {...stroke} />
            <path d="M36 34 q4.5 -5 9 0" {...stroke} />
          </g>
          <path d="M26 41 q6 6 12 0" {...stroke} />
          <ellipse cx="17" cy="40" rx="3.5" ry="2.2" fill={BLUSH} opacity="0.45" />
          <ellipse cx="47" cy="40" rx="3.5" ry="2.2" fill={BLUSH} opacity="0.45" />
        </>
      );
    case "paused":
      return (
        <>
          <path d="M19 33 h9" {...stroke} />
          <path d="M36 33 h9" {...stroke} />
          <path d="M28 43 h8" {...stroke} />
        </>
      );
    case "unwell":
      return (
        <>
          <path d="M20 29 l7 6 M27 29 l-7 6" {...stroke} strokeWidth={2.2} />
          <path d="M37 29 l7 6 M44 29 l-7 6" {...stroke} strokeWidth={2.2} />
          <path d="M25 44 q2.3 -2.5 4.6 0 t4.6 0 t4.6 0" {...stroke} strokeWidth={2.2} />
        </>
      );
    case "egg":
      return null;
  }
}

function OpenEye(props: {
  readonly cx: number;
  readonly cy: number;
  readonly r?: number;
  readonly look: readonly [number, number];
}) {
  const r = props.r ?? 4.6;
  return (
    <>
      <circle className="text-white" cx={props.cx} cy={props.cy} r={r} fill="currentColor" />
      <circle cx={props.cx + props.look[0]} cy={props.cy + props.look[1]} r={r * 0.52} fill={INK} />
      <circle
        className="text-white"
        cx={props.cx + props.look[0] + 0.9}
        cy={props.cy + props.look[1] - 1}
        r={r * 0.17}
        fill="currentColor"
      />
    </>
  );
}

function Extras(props: {
  readonly mood: DotMood;
  readonly twinkleClass: string;
  readonly zzzClass: string;
  readonly haloClass: string;
}) {
  switch (props.mood) {
    case "sleeping":
      return (
        <g
          fill="currentColor"
          className={cn("text-muted-foreground", props.zzzClass)}
          fontWeight={700}
        >
          <text x="50" y="14" fontSize="11">
            z
          </text>
          <text x="57" y="6" fontSize="8">
            z
          </text>
        </g>
      );
    case "needsYou":
      return (
        <g>
          <circle
            className={cn("text-warning", props.haloClass)}
            cx="53"
            cy="11"
            r="9"
            fill="currentColor"
          />
          <circle
            className="text-warning"
            cx="53"
            cy="11"
            r="8"
            fill="currentColor"
            stroke="var(--background)"
            strokeWidth="2"
          />
          <path d="M53 6.5 v5" stroke={INK} strokeWidth="2.6" strokeLinecap="round" />
          <circle cx="53" cy="15" r="1.4" fill={INK} />
        </g>
      );
    case "happy":
      return (
        <path
          className={cn("text-warning", props.twinkleClass)}
          d="M54 6 l1.4 3.6 3.6 1.4 -3.6 1.4 -1.4 3.6 -1.4 -3.6 -3.6 -1.4 3.6 -1.4 Z"
          fill="currentColor"
        />
      );
    case "paused":
      return (
        <g>
          <circle
            className="text-muted-foreground"
            cx="53"
            cy="11"
            r="8"
            fill="currentColor"
            stroke="var(--background)"
            strokeWidth="2"
          />
          <path
            className="text-white"
            d="M50.5 7.5 v7 M55.5 7.5 v7"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeLinecap="round"
          />
        </g>
      );
    case "unwell":
      return (
        <path
          className="text-info"
          d="M51 9 q3 5 0 7 q-3 -2 0 -7 Z"
          fill="currentColor"
          stroke="var(--background)"
          strokeWidth="1"
        />
      );
    default:
      return null;
  }
}
