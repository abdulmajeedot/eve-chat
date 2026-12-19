import { eveChannel } from "eve/channels/eve";
import { localUser } from "#lib/auth.ts";

export default eveChannel({ auth: [localUser] });
