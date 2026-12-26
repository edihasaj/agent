#!/usr/bin/env node
// Uses Node built-ins only, so setup can run it before the skill's packages exist.
import { checkPrivateSearch } from "./private-search.js";

const { ok, message } = await checkPrivateSearch();
(ok ? console.log : console.error)(`${ok ? "" : "error: "}agent-search: ${message}`);
process.exitCode = ok ? 0 : 1;
