// Display labels only; never import server configuration or credentials here.
import labels from "../../member-labels.local.json";
export const memberLabels: Readonly<Record<"member1" | "member2" | "joint", string>> = labels;
