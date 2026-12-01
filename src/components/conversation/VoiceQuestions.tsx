import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowLeft, ArrowRight, Check, X } from "lucide-react";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Kbd } from "../ui/kbd";
import { cn } from "../lib/utils";

/**
 * One question about one voice (voiceQuestions.mjs): a line it said, and the
 * names it may be. No names: a voice Barley has not met. One: Barley's guess,
 * to confirm. Two: the two people it sounds most like.
 */
export type VoiceQuestion = {
  speaker: string;
  segmentId: string;
  text: string;
  at: string;
  choices: string[];
};

type Props = {
  questions: VoiceQuestion[];
  /** The names Barley knows, offered as the reader types one. */
  names?: readonly string[];
  /** A name for the voice, or null when the question was skipped. */
  onAnswer: (speaker: string, name: string | null) => void;
  onClose: () => void;
  className?: string;
};

const SWIPE_PX = 80;
const LEAVE_MS = 160;

const reducedMotion = () =>
  typeof window !== "undefined" &&
  window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;

/**
 * "Who said this?", after a conversation (Alex, 2026-11-29): one line a voice,
 * answered with an arrow key, a two-finger swipe or a press. An answer names
 * that voice everywhere in this conversation and teaches Barley the voice, so
 * the next conversation with the same people names them itself.
 *
 * The arrow keys are the card's only while the focus is inside it or on
 * nothing, as with the tour: on any other control they are that control's.
 */
export function VoiceQuestions({ questions, names = [], onAnswer, onClose, className }: Props) {
  const { t } = useTranslation();
  // A name typed a little differently would start a second person, so the
  // names Barley knows are offered as the reader types.
  const namesList = useId();
  const [index, setIndex] = useState(0);
  const [typing, setTyping] = useState(false);
  const [draft, setDraft] = useState("");
  const [leaving, setLeaving] = useState<"left" | "right" | "down" | null>(null);
  const [named, setNamed] = useState(0);
  const card = useRef<HTMLDivElement>(null);
  const swipe = useRef({ dx: 0, until: 0 });
  const question = questions[index];
  const choices = useMemo(() => (question && !typing ? question.choices : []), [question, typing]);

  const answer = useCallback(
    (name: string | null, side: "left" | "right" | "down") => {
      if (!question || leaving) return;
      setLeaving(side);
      window.setTimeout(
        () => {
          onAnswer(question.speaker, name);
          if (name) setNamed((count) => count + 1);
          setLeaving(null);
          setTyping(false);
          setDraft("");
          setIndex((i) => i + 1);
        },
        reducedMotion() ? 0 : LEAVE_MS
      );
    },
    [question, leaving, onAnswer]
  );

  // Left and right: the two names, or No and Yes for Barley's guess.
  const left = useCallback(() => {
    if (!question || typing) return;
    if (choices.length === 2) answer(choices[0], "left");
    else if (choices.length === 1) setTyping(true);
  }, [question, typing, choices, answer]);
  const right = useCallback(() => {
    if (!question || typing) return;
    if (choices.length === 2) answer(choices[1], "right");
    else if (choices.length === 1) answer(choices[0], "right");
  }, [question, typing, choices, answer]);

  useEffect(() => {
    if (!question) return;
    const onKey = (event: KeyboardEvent) => {
      const active = document.activeElement;
      const ours = card.current?.contains(active) ?? false;
      if (!ours && active && active !== document.body) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (typing && event.key !== "Escape") return;
      if (event.key === "ArrowLeft") left();
      else if (event.key === "ArrowRight") right();
      else if (event.key === "ArrowDown") answer(null, "down");
      else if (event.key === "Escape") {
        if (typing && question.choices.length) setTyping(false);
        else onClose();
      } else return;
      event.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [question, typing, left, right, answer, onClose]);

  // A two-finger swipe across the card is a press of that side.
  const onWheel = (event: React.WheelEvent) => {
    if (typing || Math.abs(event.deltaX) <= Math.abs(event.deltaY)) return;
    const now = performance.now();
    if (now < swipe.current.until) return;
    swipe.current.dx += event.deltaX;
    if (Math.abs(swipe.current.dx) >= SWIPE_PX) {
      const toRight = swipe.current.dx < 0;
      swipe.current = { dx: 0, until: now + 600 };
      if (toRight) right();
      else left();
    }
  };

  if (!question) {
    if (!named) return null;
    return (
      <div
        role="status"
        className={cn(
          "flex items-center gap-3 rounded-lg border border-border bg-muted/40 px-4 py-2.5 text-[13px]",
          className
        )}
      >
        <Check aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
        <span className="text-muted-foreground">
          {t("oats.voiceQuestions.done", { count: named })}
        </span>
        <Button
          variant="ghost"
          size="icon-sm"
          className="-my-1 ml-auto"
          aria-label={t("oats.voiceQuestions.close")}
          onClick={onClose}
        >
          <X aria-hidden="true" />
        </Button>
      </div>
    );
  }

  const guess = choices.length === 1;
  const title = guess
    ? t("oats.voiceQuestions.guess", { name: choices[0] })
    : t("oats.voiceQuestions.title");
  return (
    <div
      ref={card}
      role="group"
      aria-label={title}
      onWheel={onWheel}
      className={cn(
        "overflow-hidden rounded-xl border border-border bg-card px-5 pb-4 pt-4 shadow-xs",
        className
      )}
    >
      <div className="flex items-center gap-3">
        <h2 className="text-sm font-medium">{title}</h2>
        <span className="text-[13px] tabular-nums text-muted-foreground">
          {t("oats.voiceQuestions.progress", { index: index + 1, count: questions.length })}
        </span>
        <Button
          variant="ghost"
          size="icon-sm"
          className="-my-1 ml-auto"
          aria-label={t("oats.voiceQuestions.close")}
          onClick={onClose}
        >
          <X aria-hidden="true" />
        </Button>
      </div>

      <div
        className={cn(
          "transition-[transform,opacity] duration-150 ease-out motion-reduce:transition-none",
          leaving === "left" && "-translate-x-6 opacity-0",
          leaving === "right" && "translate-x-6 opacity-0",
          leaving === "down" && "translate-y-2 opacity-0"
        )}
      >
        <blockquote className="mt-3 flex items-baseline gap-4 border-l-2 border-border pl-4">
          <p className="min-w-0 flex-1 text-[15px] leading-relaxed">{question.text}</p>
          <span className="shrink-0 text-[13px] tabular-nums text-muted-foreground">
            {question.at}
          </span>
        </blockquote>

        {typing || !choices.length ? (
          <form
            className="mt-4 flex items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              const name = draft.trim();
              if (name) answer(name, "right");
            }}
          >
            <Input
              autoFocus={typing}
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              placeholder={t("oats.voiceQuestions.namePlaceholder")}
              aria-label={t("oats.voiceQuestions.namePlaceholder")}
              list={names.length ? namesList : undefined}
              autoComplete="off"
              className="h-9 max-w-64"
            />
            {names.length > 0 && (
              <datalist id={namesList}>
                {names.map((name) => (
                  <option key={name} value={name} />
                ))}
              </datalist>
            )}
            <Button type="submit" variant="secondary" disabled={!draft.trim()}>
              {t("oats.voiceQuestions.save")}
            </Button>
            <Button
              type="button"
              variant="ghost"
              className="ml-auto"
              onClick={() => answer(null, "down")}
            >
              {t("oats.voiceQuestions.skip")}
            </Button>
          </form>
        ) : (
          <div className="mt-4 flex items-center gap-2">
            <Button variant="outline" onClick={left}>
              <Kbd className="-ml-1">
                <ArrowLeft aria-hidden="true" className="size-3" />
              </Kbd>
              {guess ? t("oats.voiceQuestions.no") : choices[0]}
            </Button>
            <Button variant="outline" onClick={right}>
              {guess ? t("oats.voiceQuestions.yes") : choices[1]}
              <Kbd className="-mr-1">
                <ArrowRight aria-hidden="true" className="size-3" />
              </Kbd>
            </Button>
            {!guess && (
              <Button variant="ghost" onClick={() => setTyping(true)}>
                {t("oats.voiceQuestions.someoneElse")}
              </Button>
            )}
            <Button variant="ghost" className="ml-auto" onClick={() => answer(null, "down")}>
              {t("oats.voiceQuestions.skip")}
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
