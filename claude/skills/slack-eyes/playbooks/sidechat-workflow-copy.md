# Copy a SideChat workflow to other accounts

Use when: a teammate asks to copy one account's SideChat or Workflows setup to other accounts ("copy the SideChat/Workflow
set up from <companyId> and apply it to <companyId> & <companyId>"). The ids are company ids (`users/<id>`).

## What exists

- The in-app agency sync (`lib/api/integrations/agency.usecase.ts`, syncAgencySlack) copies only from a parent agency to
  its own sub-accounts. Accounts under different parents (for example StoryTale Creations vs the SideShift agency
  `PlMGSmHTJOYG9QzdbemHiKgPIJB3`) need the ops workflow below.
- Ops workflow (merged #14741, #14774): Actions "Copy SideChat workflow" (`.github/workflows/copy-sidechat-workflow.yml`,
  script `scripts/ops/copy-sidechat-workflow.ts`). Inputs: `source=<companyId>/<workflowId>`, `targets=<id>,<id>`,
  `execute`. Dry run first, then execute; the log is the run's artifact (`gh run download <run>`).
  `gh workflow run copy-sidechat-workflow.yml --ref main -f source=... -f targets=... -f execute=false`
- Each target gets one copy (id `wf_copy_<hash of source+target>`, so a rerun updates it) on every ACTIVE campaign of
  that account, through the Workflows builder's save as the target, which switches those campaigns' SideChat on.

## Checks before running

- Workflows live in `users/<companyId>` `integrations.slack.workflows` (the doc is large: read it in a script or with a
  file dump, not in the chat). A campaign page's workflow has `managedBy.campaignId` and id `sidechat_<campaignId>`.
- Grants the save needs on each target: `feature_grants` rows `campaign_comment_dm` and `workflows_beta` (replica).
- Local runs need prod's switches (`WORKFLOW_GRAPH_EXECUTION=on SIDECHAT_WORKFLOWS=on SIDECHAT_WORKFLOWS_COMPANIES='*'`)
  or the save refuses "Advanced workflows aren't turned on for this company yet". Liam's PG login cannot read
  `comment_dm_creator_links` (42501), so a local `--apply` fails: execute only through the Actions workflow.

## After execute: the creator step

- Switching a campaign on runs `handleCommentDmCampaignEnabled` in the background: creators lacking access get a
  reconnect ask in chat; accounts that already have access are switched on. The Actions job has none of
  `CREATOR_SOCIAL_OAUTH_TOKEN_ENCRYPTION_KEY`, `CREATOR_SOCIAL_OAUTH_STATE_SECRET`, `CHAT_WIDGETS_SIGNING_SECRET`, so in
  the 12-07 run the asks went out with a plain campaign-page link (no signed button), and 11 ready accounts logged
  "Unable to decrypt creator social OAuth token" and stayed off.
- Required step after every execute: run the internal-dashboard action `admin-tools/sidechat-enable:POST`
  (`{ companyId }`) for each target yourself. Preview it, approve it in the agent Chrome, then call
  run_dashboard_action. Liam gave standing permission on 12-07 (memory `sidechat-enable-agent-approves`), so never
  hand him the link. On 12-07 it switched on all 9 waiting creators at once. The hourly sweep (`/api/cron/creator-oauth-identity`)
  had reached only 2 of them in two runs.
- Check `instagram_comment_dm_consents` by contract_id with the internal-dashboard postgres_query (the replica MCP
  login is refused on that table).

## Reply

- Say it is done and on which campaigns. Do not add "next time just send the ids": the 12-07 reporter read it as a request and asked "send what IDs?", and Liam had to wave it off.
