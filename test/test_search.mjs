import assert from "node:assert/strict";
import test from "node:test";

import { rankEmojis } from "../emoji-copy@felipeftn/handlers/search.js";

const emoji = (unicode, name, description, keywords = "", clicked_times = 0) => ({
  unicode,
  name,
  description,
  keywords,
  clicked_times,
});

test("whole-word description match beats a CLDR keyword match", () => {
  const melting = emoji(
    "🫠",
    "melting face",
    "melting face face-smiling",
    "face smiling sarcastic lol liquid hot",
  );
  const rolling = emoji(
    "🤣",
    "rolling on the floor laughing",
    "rolling on the floor laughing floor laugh rolling lol rofl face-smiling",
    "face smiling tear rolling rofl lol",
  );
  assert.equal(rankEmojis([melting, rolling], "lol")[0].unicode, "🤣");
});

test("keyword-only matches prefer the shorter emoji name", () => {
  const waving = emoji(
    "👋",
    "waving hand",
    "waving hand hand wave waving hand-fingers-open",
    "bye cya hello hey hi wave",
  );
  const hugging = emoji(
    "🫂",
    "people hugging",
    "people hugging hugging person-symbol",
    "comfort embrace hello hug thanks",
  );
  assert.equal(rankEmojis([hugging, waving], "hello")[0].unicode, "👋");
});

test("emoji whose own name matches ranks above a longer phrase", () => {
  const fire = emoji(
    "🔥",
    "fire",
    "fire remove flame burn hot lit bars sky & weather",
    "af burn fire flame hot lit",
  );
  const heartOnFire = emoji(
    "❤️‍🔥",
    "heart on fire",
    "heart on fire burn love lust sacred",
    "burn fire heart love lust sacred",
  );
  assert.equal(rankEmojis([heartOnFire, fire], "fire")[0].unicode, "🔥");
});

test("ties prefer the most-used emoji", () => {
  const first = emoji("😀", "grinning face", "grinning face grin smile happy", "", 1);
  const second = emoji("😃", "grinning face", "grinning face grin smile happy", "", 9);
  assert.equal(rankEmojis([first, second], "happy")[0].unicode, "😃");
});

test("empty queries return no results", () => {
  const happy = emoji("😀", "grinning face", "grinning face happy");
  assert.deepEqual(rankEmojis([happy], "   "), []);
});
