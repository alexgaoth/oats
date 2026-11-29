# Changelog

All notable changes to Barley (called Oats before 0.4.0) will be documented in this file.

This repository (`oats-arum`) begins fresh at Stage 0 of `IMPLEMENTATION.md`.
It carries forward the `conversationAide`/`conversationGraph` core and other
work already landed in the `../oats` OpenWhispr fork, but starts its own
history rather than importing OpenWhispr's changelog. See `UPSTREAM.md` for
provenance.

## [Unreleased]

- Repo bootstrap (Stage 0).
- Imported the OpenWhispr-based Oats engine baseline (Stage 1).
- Cut the SaaS umbilical — accounts, cloud sync, workspaces/teams, referrals,
  usage/billing, and OpenWhispr's own hosted cloud — leaving local + BYOK
  providers only (Stage 2).
- Rebranded to Oats / arum: `com.arum.oats` app id, `oats://` protocol,
  `OATS_*` env vars, the oat-milk / Steel-cut design tokens (DESIGN.md §3),
  the husked-oat app icon (DESIGN.md §2), and a full brand-string + locale
  sweep (Stage 3).
- Renamed to Barley (2026-11-28). Only the name people see changed: the
  data folder, the bundle ID `com.arum.oats`, the keychain service and the
  `oats://` protocol keep their names, so an update finds everything where
  it was.
- A name given to a voice in a room conversation is learned: at the next
  Stop, a voice Barley is sure of (0.75 alike or more to one the reader named)
  is named. Each person's voice is kept with its conversation, about 200
  numbers and no audio (docs/room-speakers.md).
- "Who said this?": after a room conversation, Barley asks about up to three
  voices nobody has named, one line each, with its guess when it has one. An
  answer (an arrow key, a swipe or a press) names the voice and teaches it to
  Barley. A name is the same person however it is cased.
