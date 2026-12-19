import { DESIGN } from "@eve-chat/documents/tools";
import { defineSkill } from "eve/skills";

/** The same text as the browser agent's skill (apps/web/src/browser/tools.ts). */
export default defineSkill({ description: DESIGN.description, content: DESIGN.body });
