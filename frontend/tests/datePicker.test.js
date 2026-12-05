import assert from "node:assert/strict";
import test from "node:test";
import { openDatePicker } from "../src/components/datePicker.js";

test("opens the native date picker when showPicker is available", () => {
  let pickerOpened = false;
  const input = {
    showPicker() {
      pickerOpened = true;
    },
    click() {
      throw new Error("The native click fallback should not be used");
    },
  };

  openDatePicker(input);

  assert.equal(pickerOpened, true);
});

test("falls back to clicking the date input when showPicker is unavailable", () => {
  let inputClicked = false;
  const input = {
    click() {
      inputClicked = true;
    },
  };

  openDatePicker(input);

  assert.equal(inputClicked, true);
});
