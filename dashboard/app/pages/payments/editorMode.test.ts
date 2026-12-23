import { expect, test } from "bun:test";
import { type EditorEvent, type EditorMode, editing, nextMode } from "./editorMode.ts";

const failedSave: EditorMode = { _tag: "form", failed: "save" };
const categories: EditorMode = { _tag: "picker", kind: "category", naming: false, failed: null };
const naming: EditorMode = { _tag: "picker", kind: "category", naming: true, failed: null };
const confirm: EditorMode = { _tag: "confirmDelete" };
const saving: EditorMode = { _tag: "saving" };
const deleting: EditorMode = { _tag: "deleting" };
const openMerchants: EditorEvent = { _tag: "openPicker", kind: "merchant" };

test("the payment editor moves only on the events that apply to its mode", () => {
  const steps: ReadonlyArray<readonly [EditorMode, EditorEvent, EditorMode]> = [
    // A list opens from the details, and closing it brings back the details' message.
    [editing, openMerchants, { _tag: "picker", kind: "merchant", naming: false, failed: null }],
    [failedSave, openMerchants, { _tag: "picker", kind: "merchant", naming: false, failed: "save" }],
    [categories, "name", naming],
    [naming, "closePicker", editing],
    [{ ...categories, failed: "delete" }, "closePicker", { _tag: "form", failed: "delete" }],
    [categories, openMerchants, categories],
    [confirm, openMerchants, confirm],
    [saving, openMerchants, saving],
    [editing, "name", editing],
    [editing, "closePicker", editing],
    // The delete question replaces any message, and cancelling it shows the details without one.
    [failedSave, "askDelete", confirm],
    [confirm, "cancelDelete", editing],
    [categories, "askDelete", categories],
    [deleting, "cancelDelete", deleting],
    [editing, "cancelDelete", editing],
    // Saving starts from the details or a list, never under the delete question or while busy.
    [failedSave, "save", saving],
    [naming, "save", saving],
    [confirm, "save", confirm],
    [saving, "save", saving],
    [deleting, "save", deleting],
    [confirm, "delete", deleting],
    [editing, "delete", editing],
    [saving, "delete", saving],
    // A failure goes back to the details and says which action did not go through.
    [saving, "failed", failedSave],
    [deleting, "failed", { _tag: "form", failed: "delete" }],
    [editing, "failed", editing],
    [confirm, "failed", confirm],
    // Reading a logo clears the last failure and nothing else.
    [failedSave, "readLogo", editing],
    [{ ...categories, failed: "save" }, "readLogo", categories],
    [confirm, "readLogo", confirm],
    [deleting, "readLogo", deleting],
  ];
  for (const [from, event, to] of steps) expect([from, event, nextMode(from, event)]).toEqual([from, event, to]);
});

test("an event that doesn't apply returns the mode it was given", () => {
  expect(nextMode(saving, "askDelete")).toBe(saving);
  expect(nextMode(editing, "readLogo")).toBe(editing);
  expect(nextMode(naming, "name")).toBe(naming);
});
