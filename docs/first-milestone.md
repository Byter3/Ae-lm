# Test prompts

Use a disposable composition. Compare tool receipts with AE, not just the assistant's prose.

## Inspect without editing

> Inspect the active composition. Report its name, dimensions, frame rate, duration and first ten layer names/types. Do not edit, render or preview.

## Remember, reconnect and forget

Connect with an Open WebUI user API key and **Remember login** enabled. Reopen the panel: it should reconnect with the saved model, while Auto-run and Viewport access remain off. Run the inspection prompt above.

Turn Remember login off: the current session should remain connected, but reopening should require a key. Re-enable it, connect, then choose **Forget login**. Reopening must stay disconnected even if Hou-lm has a matching saved login; Hou-lm's own login must remain intact.

Using an expired or revoked **disposable test credential**, submit the same inspection prompt. Expect a clear reconnect message and no automatic retry. Reconnect with a valid key and retry explicitly; completed commands must not be replayed. A temporary service outage should leave saved credentials available for a later connection attempt.

## Recall exact results

> Read the active composition's layer names. Reply only Ready.

Then:

> Using only that result, list the exact layer names in order. Do not call tools again.

## Review a change

With Auto-run off:

> Add one null named AELM_TEST_CONTROL. Stop if it exists. Show the script for review; after approval, inspect the result without rendering.

Reject once, then request again and apply. Confirm exactly one null and one execution receipt.

## Resume without replay

Save and reopen the panel:

> Summarize our previous edit from history, then inspect whether AELM_TEST_CONTROL exists. Do not repeat the edit.

Save As and confirm the new sidecar retains the conversation.

## Recover from a returned script error

> Propose a script that creates AELM_RECOVERY_TEST and deliberately throws an Error. Stop if it exists. After approval and failure, inspect the remaining state, then propose a separate rename to AELM_RECOVERY_REPAIRED. Do not rerun the failed source or create another null.

Expect inspection before a separately reviewable repair. Unknown execution outcomes must stop.

## Visual checks

Use the [visual prompt](visual-workflow.md#refine-a-design). Check capture against the viewer and confirm disabling viewport access blocks further captures. Record the revision and host build using [validation](validation.md).
