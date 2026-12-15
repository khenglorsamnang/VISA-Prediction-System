import assert from "node:assert/strict";
import test from "node:test";
import {
  calendarDateToISO,
  getCalendarDays,
  isCalendarDateSelectable,
  parseCalendarDate,
} from "../src/components/calendarDateUtils.js";

test("calendar dates round-trip and reject impossible dates", () => {
  const leapDay = parseCalendarDate("2000-02-29");
  assert.ok(leapDay);
  assert.equal(calendarDateToISO(leapDay), "2000-02-29");
  assert.equal(parseCalendarDate("1900-02-29"), null);
});

test("calendar grid includes leap day and stays a consistent six weeks", () => {
  const days = getCalendarDays(parseCalendarDate("2024-02-01"));
  assert.equal(days.length, 42);
  assert.equal(days[4].getDate(), 1);
  assert.equal(days[32].getDate(), 29);
  assert.equal(days[33], null);
});

test("calendar date constraints use ISO date boundaries", () => {
  assert.equal(
    isCalendarDateSelectable("2026-03-01", "2026-03-01", "2026-03-31"),
    true,
  );
  assert.equal(
    isCalendarDateSelectable("2026-02-28", "2026-03-01", "2026-03-31"),
    false,
  );
  assert.equal(
    isCalendarDateSelectable("2026-04-01", "2026-03-01", "2026-03-31"),
    false,
  );
});
