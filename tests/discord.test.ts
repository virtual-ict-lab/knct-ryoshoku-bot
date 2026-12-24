// SPDX-FileCopyrightText: 2026 mothue
// SPDX-License-Identifier: AGPL-3.0-only

import { expect, test } from "bun:test";
import {
  makeEmbed,
  responseFor,
  isAdminAllowed,
  commandDefinitions,
} from "../src/commands";
import { MealSchema, type DailyMenu } from "../src/model";
import { meal as transcribeMeal } from "./fixtures";
const day: DailyMenu = {
  date: "2026-10-16",
  breakfast: transcribeMeal("[ A ]\nごはん\n[ B ]\nパン"),
  lunch: transcribeMeal("カレーライス"),
  dinner: transcribeMeal(""),
};
test("embeds preserve A/B text and show empty meals explicitly", () => {
  const e = makeEmbed(day, "本日").toJSON();
  expect(e.fields![0]!.value).toBe("[ A ]\nごはん\n[ B ]\nパン");
  expect(e.fields![2]!.value).toContain("読み取り結果なし");
});
test("bounds long fields to Discord limits", () => {
  const long = { ...day, lunch: transcribeMeal("長い献立".repeat(1000)) };
  const e = makeEmbed(long, "本日").toJSON();
  expect(e.fields!.every((f) => f.value.length <= 1024)).toBe(true);
});

test("marks only the uncertain display line using normalized cached OCR warnings", () => {
  const lunch = transcribeMeal("ごはん\n野菜ｻﾗﾀﾞ\n野菜サラダ風スープ", [
    "OCR要確認 (0.72): 野菜ｻﾗﾀﾞ",
  ]);
  const e = makeEmbed({ ...day, lunch }, "本日").toJSON();
  expect(e.fields![1]!.value).toBe("ごはん\n⚠️ 野菜サラダ\n野菜サラダ風スープ");
  expect(e.fields![0]!.value).not.toContain("⚠️");
  expect(e.fields!.every((field) => field.inline)).toBe(true);
  expect(lunch.text).toBe("ごはん\n野菜サラダ\n野菜サラダ風スープ");
});

test("shows the omitted line count in its meal without revealing discarded OCR text", () => {
  const breakfast = transcribeMeal("ごはん\n47", [
    "低信頼度のため表示省略 (0.10): 済",
    "低信頼度のため表示省略 (0.32): 4",
    "OCR要確認 (0.72): 47",
  ]);
  const e = makeEmbed({ ...day, breakfast }, "本日").toJSON();
  expect(e.fields![0]!.value).toBe(
    "ごはん\n⚠️ 47\n\n⚠️ 認識が不確かな2行を省略",
  );
  expect(e.fields![1]!.value).toBe("カレーライス");
});

test("marks an empty OCR result where no dish line can be identified", () => {
  const dinner = transcribeMeal("", [
    "読み取り結果が空です（未提供または認識できなかった可能性があります）",
  ]);
  const e = makeEmbed({ ...day, dinner }, "本日").toJSON();
  expect(e.fields![2]!.value).toStartWith("⚠️ 読み取り結果なし");
});

test("keeps omission notices visible when a long meal needs clipping", () => {
  const lunch = transcribeMeal("長い献立\n".repeat(400), [
    "低信頼度のため表示省略 (0.12): discarded",
  ]);
  const e = makeEmbed({ ...day, lunch }, "本日").toJSON();
  expect(e.fields![1]!.value.length).toBeLessThanOrEqual(1024);
  expect(e.fields![1]!.value).toContain("続きは原PDFを確認してください");
  expect(e.fields![1]!.value).toEndWith("⚠️ 認識が不確かな1行を省略");
});

test.each(["today", "tomorrow", "search"])(
  "%s explains the warning marker next to the affected line",
  (command) => {
    const lunch = transcribeMeal("野菜サラダ", [
      "OCR要確認 (0.72): 野菜サラダ",
    ]);
    const response = responseFor(command, { ...day, lunch }, day.date);
    expect(response.content).toContain("⚠️");
    expect(response.embeds![0]!.toJSON().fields![1]!.value).toBe(
      "⚠️ 野菜サラダ",
    );
  },
);

test("attaches the PDF capture of each uncertain meal resolved against the menu JSON", () => {
  const image = "archive/2026/0001_2026-10-12_2026-10-18/2026-10-16-lunch.png";
  const lunch = {
    ...transcribeMeal("野菜サラダ", ["OCR要確認 (0.72): 野菜サラダ"]),
    issueImage: image,
  };
  const embeds = responseFor(
    "today",
    { ...day, lunch },
    day.date,
    "https://example.com/menu/kondate.json",
  ).embeds!.map((embed) => embed.toJSON());
  expect(embeds).toHaveLength(2);
  expect(embeds[1]!.title).toBe("⚠️ 昼食の確認が必要な箇所");
  expect(embeds[1]!.image!.url).toBe(`https://example.com/menu/${image}`);
});

test("adds no capture embeds when the API provides no images", () => {
  const lunch = transcribeMeal("野菜サラダ", ["OCR要確認 (0.72): 野菜サラダ"]);
  expect(
    responseFor(
      "today",
      { ...day, lunch },
      day.date,
      "https://example.com/kondate.json",
    ).embeds,
  ).toHaveLength(1);
});

test.each([
  "https://evil.example/a.png",
  "//evil.example/a.png",
  "archive/../../a.png",
  42,
])("ignores the unusable capture path %p without rejecting the menu", (path) => {
  const parsed = MealSchema.parse({
    ...transcribeMeal("ごはん"),
    issueImage: path,
  });
  expect(parsed.text).toBe("ごはん");
  expect(parsed.issueImage).toBeUndefined();
});

test("missing tomorrow never substitutes today and replies privately", () => {
  const r = responseFor("tomorrow", null, "2026-10-17");
  expect(r.ephemeral).toBe(true);
  expect(r.content).toContain("2026-10-17");
  expect(r.embeds).toBeUndefined();
  expect(responseFor("today", day, day.date).ephemeral).toBe(false);
});
test("admin commands allow every listed user and deny everyone else", () => {
  expect(isAdminAllowed("123", ["123", "456"])).toBe(true);
  expect(isAdminAllowed("456", ["123", "456"])).toBe(true);
  expect(isAdminAllowed("789", ["123", "456"])).toBe(false);
  expect(isAdminAllowed("123", [])).toBe(false);
});
test("keeps legacy user command names and seven weekday choices", () => {
  const commands = commandDefinitions().map((c) => c.toJSON());
  expect(commands.map((c) => c.name)).toEqual([
    "today",
    "tomorrow",
    "search",
    "help",
    "privacy",
    "vj",
  ]);
  const search = commands.find((c) => c.name === "search")!;
  expect((search.options![0] as { choices: unknown[] }).choices.length).toBe(7);
});
