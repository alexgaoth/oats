import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "../ui/button";
import { ConfirmDialog } from "../ui/dialog";
import { SettingRow, SettingsSection } from "./SettingsKit";
import { ledgerDate } from "../../helpers/ledgerDate.mjs";
import type { RoomPerson } from "../../types/electron";

type Target = RoomPerson | "everyone";

/**
 * Settings › People: the people Barley knows by voice, and forgetting them.
 *
 * A person is learned when a reader names a voice in a room conversation
 * (knownVoices.mjs, database.js `nameRoomVoice`). Voices are kept by default
 * (Alex, 2026-11-29), so this page shows what is kept and removes it: Forget
 * deletes every voice named as that person, and the conversations keep the
 * names they show. A typo is fixed where it was made, by renaming the speaker
 * in that conversation, which moves the voice.
 */
export function PeopleSettings() {
  const { t, i18n } = useTranslation();
  // null until the first answer, so the empty state never flashes first.
  const [people, setPeople] = useState<RoomPerson[] | null>(null);
  const [failed, setFailed] = useState<"list" | "forget" | null>(null);
  // The dialog keeps its target while it closes, so its words do not change
  // during the fade.
  const [asking, setAsking] = useState(false);
  const [target, setTarget] = useState<Target | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const list = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    const result = await window.electronAPI?.listRoomPeople?.();
    if (result && !result.success) {
      setFailed("list");
      setPeople([]);
      return;
    }
    setFailed(null);
    setPeople(result?.people ?? []);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const ask = (next: Target, button: HTMLElement) => {
    opener.current = button;
    setTarget(next);
    setAsking(true);
  };

  const forget = async (forgotten: Target) => {
    const result =
      forgotten === "everyone"
        ? await window.electronAPI?.forgetAllRoomPeople?.()
        : await window.electronAPI?.forgetRoomPerson?.(forgotten.id);
    await load();
    if (result && !result.success) setFailed("forget");
  };

  const name = target && target !== "everyone" ? target.name : "";
  return (
    <>
      <SettingsSection
        title={t("settingsPage.people.title")}
        description={t("settingsPage.people.description")}
        footer={
          failed ? (
            <span role="alert" className="text-destructive">
              {failed === "list"
                ? t("settingsPage.people.listFailed")
                : t("settingsPage.people.forgetFailed")}
            </span>
          ) : undefined
        }
      >
        <div ref={list} tabIndex={-1} className="divide-y divide-border outline-none">
          {people === null ? (
            <p className="px-5 py-4 text-[13px] text-muted-foreground">{t("common.loading")}</p>
          ) : people.length === 0 ? (
            <p className="px-5 py-4 text-[13px] leading-5 text-muted-foreground">
              {t("settingsPage.people.empty")}
            </p>
          ) : (
            people.map((person) => (
              <SettingRow
                key={person.id}
                label={person.name}
                description={t("settingsPage.people.heard", {
                  count: person.conversations,
                  date: ledgerDate(person.lastHeardAt, { locale: i18n.language }),
                })}
              >
                <Button
                  variant="ghost"
                  size="sm"
                  data-forget-person={person.id}
                  aria-label={t("settingsPage.people.forgetLabel", { name: person.name })}
                  onClick={(event) => ask(person, event.currentTarget)}
                >
                  {t("settingsPage.people.forget")}
                </Button>
              </SettingRow>
            ))
          )}
        </div>
      </SettingsSection>

      {!!people?.length && (
        <div className="-mt-4 px-1">
          <Button
            variant="outline"
            size="sm"
            className="text-destructive hover:text-destructive"
            data-forget-everyone=""
            onClick={(event) => ask("everyone", event.currentTarget)}
          >
            {t("settingsPage.people.forgetAll")}
          </Button>
        </div>
      )}

      {/* Forgetting cannot be undone, so it asks, as deleting a conversation
          does, and the safe answer has the focus. */}
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        title={
          target === "everyone"
            ? t("settingsPage.people.forgetAllTitle")
            : t("settingsPage.people.forgetTitle", { name })
        }
        description={
          target === "everyone"
            ? t("settingsPage.people.forgetAllDescription", { count: people?.length ?? 0 })
            : t("settingsPage.people.forgetDescription", { name })
        }
        confirmText={
          target === "everyone"
            ? t("settingsPage.people.forgetAll")
            : t("settingsPage.people.forget")
        }
        cancelText={t("common.cancel")}
        variant="destructive"
        onCloseAutoFocus={(event) => {
          // Back to the button that asked, or, once its row is gone, to the
          // list, so the focus never falls to the top of the window.
          event.preventDefault();
          const button = opener.current;
          if (button?.isConnected) button.focus();
          else list.current?.focus();
        }}
        onConfirm={() => {
          if (target) void forget(target);
        }}
      />
    </>
  );
}
