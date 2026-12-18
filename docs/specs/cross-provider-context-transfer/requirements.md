# Cross-Provider Context Transfer — Requirements

## Problem

Conversation forks can preserve a provider-native session while the card stays on the same
provider/model. That guarantee collapses when the user changes the forked card from Claude/Fable
to Codex/Sol: the Claude session cannot be resumed by Codex, so the renderer falls back to the
generic seeded transcript. That fallback has a small transport-oriented budget and lets recent
structured command output crowd out earlier user/assistant dialogue. Long conversations therefore
feel as if the new model forgot the task.

## Requirements

1. **R1 — All six directions.** When a non-empty card changes between Claude, Codex and
   Gemini, the target must receive the available meaningful
   dialogue before answering. Earlier goals and decisions must not be displaced by recent command
   or tool activity.
2. **R2 — Native sessions remain provider-bound.** Prefer a compatible native session for a model
   change within one CLI. Never resume another CLI's session, an untagged session, or a local
   endpoint's session against another endpoint. Incompatible switches use the same evidence replay.
3. **R3 — Preserve a return anchor.** The source provider/model/session metadata must survive the
   switch. Switching back before or after the first target-provider turn should restore the source
   native session when its provider and model still match.
4. **R4 — Preserve evidence, not just the dialogue.** On a new target thread, carry
   the available conversation, commands, tool inputs, results and edits in order, without the
   1,100-character field or 60,000-character replay cutoffs. Include the source CLI's original result for
   a matching activity even after the saved UI preview was shortened. Preserve user images.
   Never import private reasoning, system instructions or unrelated turns from a native session.
5. **R5 — Safe fallback.** Generic sessionless forks keep their bounded replay. When the native
   target is missing, replay from the owning card. Never run a previous task as a new instruction.
6. **R6 — Persistence compatibility.** Existing saved state without transfer metadata must load
   unchanged. Pending/alternate transfer metadata must survive ordinary state save, history archive,
   and history restore.
7. **R7 — One-time transfer semantics.** Once the target provider has a matching native session,
   later turns resume it normally rather than replaying the transferred dialogue on every send.
8. **R8 — Overflow is readable.** Respect the target CLI and window limits. Prefer the new request,
   original goal and dialogue over tool noise. Keep overflow available through the thread's read-only
   archive, including after resume; do not silently drop the middle of a large log or fake usage.
   Missing or damaged source files must not block sending the available conversation.
9. **R9 — Return and multi-hop.** Switching A → B → C → A must preserve the original compatible
   session and deliver the unseen B and C turns once, including their evidence. Rapid changes
   without sending, explicit compaction, failed sends, reload and history restore must not move
   the handoff cursor past unseen work. Avoid replaying the old prefix on ordinary follow-ups.

## Non-goals

- Importing Claude's native JSONL format directly into a Codex rollout file.
- Replaying provider-private system prompts or hidden chain-of-thought into another provider.
- Removing the generic bounded seeded replay used as the final recovery fallback.
- Broadly redesigning provider session storage in this slice.
