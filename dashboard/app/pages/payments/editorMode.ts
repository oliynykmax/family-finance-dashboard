// What the payment editor shows over its details, and what it is waiting for.
export type PickerKind = "category" | "merchant";
// The action that last did not go through, so the editor can say which.
export type EditorFailure = "save" | "delete";

export type EditorMode =
  // The details. `failed` holds a save or delete that did not go through, until the next try.
  | { readonly _tag: "form"; readonly failed: EditorFailure | null }
  // A list over the details. `naming` once the plus button was pressed with nothing new typed, so the search asks
  // for a name. `failed` is the details' message, which shows again once the list closes.
  | { readonly _tag: "picker"; readonly kind: PickerKind; readonly naming: boolean; readonly failed: EditorFailure | null }
  | { readonly _tag: "confirmDelete" }
  | { readonly _tag: "saving" }
  | { readonly _tag: "deleting" };

export type EditorEvent =
  | { readonly _tag: "openPicker"; readonly kind: PickerKind }
  | "name"
  | "closePicker"
  | "askDelete"
  | "cancelDelete"
  | "save"
  | "delete"
  | "failed"
  // A logo is being read, which clears the last save or delete failure.
  | "readLogo";

export const editing: EditorMode = { _tag: "form", failed: null };

/** Where the editor goes on an event. An event that doesn't apply returns the same mode, so nothing starts. */
export function nextMode(mode: EditorMode, event: EditorEvent): EditorMode {
  if (typeof event === "object")
    return mode._tag === "form" ? { _tag: "picker", kind: event.kind, naming: false, failed: mode.failed } : mode;
  switch (event) {
    case "name":
      return mode._tag === "picker" && !mode.naming ? { ...mode, naming: true } : mode;
    case "closePicker":
      return mode._tag === "picker" ? { _tag: "form", failed: mode.failed } : mode;
    case "askDelete":
      return mode._tag === "form" ? { _tag: "confirmDelete" } : mode;
    case "cancelDelete":
      return mode._tag === "confirmDelete" ? editing : mode;
    // Enter in a field submits the form under a list too.
    case "save":
      return mode._tag === "form" || mode._tag === "picker" ? { _tag: "saving" } : mode;
    case "delete":
      return mode._tag === "confirmDelete" ? { _tag: "deleting" } : mode;
    case "failed":
      return mode._tag === "saving"
        ? { _tag: "form", failed: "save" }
        : mode._tag === "deleting"
          ? { _tag: "form", failed: "delete" }
          : mode;
    case "readLogo":
      return (mode._tag === "form" || mode._tag === "picker") && mode.failed ? { ...mode, failed: null } : mode;
  }
}
