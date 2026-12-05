# A badly designed tool next to the good ones

`src/bad-notes-tool.ts` is a deliberately bad version of the notes toolset. It is never served: `src/index.ts` registers only the tools in `src/tools.ts`. This page says why the good design gets called correctly more often.

| | Bad: `notes` | Good: `list_notes`, `get_note`, `create_note`, `delete_note` |
| --- | --- | --- |
| **Name** | `notes` names a noun, not a job. A user who asks to "save a note" or "show my notes" shares one word with it, and no verb. | The verb and the noun are in the name, in the words a user would say. Clients that search tools by keyword find the right one. |
| **Description** | None. The model has only the name to go on. | Says what the tool does, what it returns and what it does not do ("It does not search"). Siblings point at each other: "To read a note's text use get_note". |
| **Granularity** | One tool does reads, writes and deletes, chosen by a string. | One tool per action. The model picks by purpose, and each tool's schema stays small. |
| **Input schema** | `action` is any string, and `data` is `any`. A typo such as `"delete"` instead of `"remove"` is accepted and silently does nothing. | Required fields, length limits, an enum for `category`, and an id pattern. Wrong calls fail early with a clear message. |
| **Annotations** | None can be right: the tool both reads and deletes, so it cannot honestly be `readOnlyHint` or `destructiveHint`. The host cannot tell when to ask for confirmation. | Reads are `readOnlyHint`, and `delete_note` is `destructiveHint`, so a host can ask before it runs. |
| **Result** | `"ok"`. After a create, the model has no id to use in the next call. | Short text plus structured output with the id, and an output schema the client can validate. |
| **Errors** | An unknown id deletes nothing and still says `ok`. | An unknown id returns an error that says what to do next: "Use list_notes to see the ids that exist." |

## The same request, two ways

A user says: *"Delete the Karachi Foods note."*

- **Bad:** the model must guess that `notes` can delete, that the action is called `remove` and not `delete`, and that `data` should be the key `note:1767…`, which it has never seen. It will often guess wrong, and the reply is `ok` either way.
- **Good:** the model calls `list_notes`, finds the id by title, and calls `delete_note` with it. The host shows its confirmation prompt because of `destructiveHint`.

The model never reads the code. It reads the name, the description and the schema, so those are the interface.
