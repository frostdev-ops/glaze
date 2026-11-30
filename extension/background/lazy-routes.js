// What Safari's and Firefox's event page loads only when a wake needs it (background/event-page.js; tools/build/event-page.js
// leaves a deferred group's files out of the manifest's list). Data only; Chrome's worker never reads it.
// groups: each lazy loader's literal list in background/background.js (or backup.js), as paths from the package root, with
// the stage that defers it. nested: what a file imports in turn when its code runs. Routes name the groups an event's
// listeners reach before they answer; a group a listener reaches only after an await is a hook in background.js instead.
// A new message type, port, alarm or broker kind gets a route here, [] when it loads nothing
// (test/platform/event-page-gate.test.js replays every route through the gate).
var GZ_LAZY_ROUTES = (() => {
  const groups = {
    // Stage 1: the catalogues. The event page loads the UI language's (GZ_LAZY.need with its file); English loads none.
    i18n: { stage: 1, files: ['i18n/de.js', 'i18n/es.js', 'i18n/fr.js', 'i18n/nl.js', 'i18n/pt-BR.js'] },
    // Stage 2: a paper's .docx and a spreadsheet's .xlsx for Drive, and a restored backup's papers.
    docx: { stage: 2, files: ['writer/writer-styles.js', 'vendor/pm.js', 'writer/writer-schema.js', 'writer/writer-color.js', 'core/zip.js', 'core/doctext.js', 'writer/writer-docx.js', 'writer/writer-objects-docx.js', 'writer/writer-format.js', 'writer/writer-submit.js'] },
    sheets: { stage: 2, files: ['documents/sheets/sheet-model.js', 'documents/sheets/sheet-numfmt.js', 'documents/sheets/sheet-formula.js', 'core/doctext.js', 'core/zip.js', 'documents/sheets/sheet-xlsx.js', 'documents/sheets/sheet-data.js'] },
    'backup-papers': { stage: 2, files: ['vendor/pm.js', 'writer/writer-schema.js', 'writer/writer-styles.js', 'writer/writer-papers.js', 'writer/writer-sources.js'] },
    // Stage 3: AI, agents and QuickJS.
    ai: { stage: 3, files: ['writer/writer-sources.js', 'writer/writer-cite.js', 'ai/schema.js', 'ai/request.js', 'ai/stream.js', 'ai/failure.js', 'ai/endpoint.js', 'ai/text.js', 'ai/visual-cache.js', 'ai/models.js', 'ai/providers.js', 'ai/providers/openai.js', 'ai/providers/device.js', 'ai/providers/apple.js', 'ai/local/store.js', 'ai/local/updates.js', 'ai/local/format.js', 'ai/local/link.js', 'ai/local/ladder.js', 'ai/providers/local.js', 'ai/tools.js', 'ai/loop.js', 'ai/task.js', 'ai/memory.js', 'ai/agent/memory.js', 'ai/recall.js', 'ai/tasks/syllabus-read.js', 'ai/tasks/writer-context.js', 'ai/tasks/writer-complete.js', 'ai/tasks/writer-review.js', 'ai/tasks/writer-image.js', 'ai/tasks/writer-feedback.js', 'ai/tasks/writer-outline.js', 'ai/tasks/writer-requirements.js', 'ai/tasks/writer-cite.js', 'ai/tasks/writer-decide.js', 'ai/tasks/wording.js', 'ai/tasks/study-help.js', 'ai/current.js', 'ai/tasks/agent-tools.js', 'ai/tasks/chat-compact.js', 'ai/agent/js.js', 'ai/agent/places.js', 'ai/agent/wakes.js', 'ai/agent/school.js', 'ai/settings.js', 'ai/broker.js', 'ai/ask.js'] },
    memory: { stage: 3, files: ['ai/memory.js'] },
    'memory-manager': { stage: 3, files: ['ai/memory-manager.js'] },
    'model-updates': { stage: 3, files: ['ai/local/updates.js'] },
    agents: { stage: 3, files: ['agents/agent-frames.js', 'agents/agent-link.js'] },
    grants: { stage: 3, files: ['ai/request.js', 'ai/schema.js', 'ai/tools.js', 'agents/grants.js'] },
    mcp: { stage: 3, files: ['ai/request.js', 'ai/schema.js', 'ai/tools.js', 'ai/failure.js', 'ai/loop.js', 'mods/modapi.js', 'mods/modwidget.js', 'mods/modbroker.js', 'mods/modtools.js', 'agents/grants.js', 'agents/registry.js', 'agents/tools-study.js', 'agents/tools-grades.js', 'documents/doc-home.js', 'writer/writer-sources.js', 'writer/writer-tools.js', 'agents/writer.js', 'agents/tabs.js', 'agents/tools-assign.js', 'agents/wire.js', 'agents/approve.js', 'agents/calls.js', 'agents/modroute.js'] },
    'mcp-assign': { stage: 3, files: ['agents/tools-assign.js'] },
    'mcp-writer': { stage: 3, files: ['agents/writer.js'] },
    // Stage 4: documents, Drive, sharing, planner, mods and media.
    'doc-files': { stage: 4, files: ['documents/doc-files.js'] },
    media: { stage: 4, files: ['looks/media.js'] },
    modbroker: { stage: 4, files: ['mods/modapi.js', 'mods/modwidget.js', 'mods/modbroker.js'] },
    sessions: { stage: 4, files: ['sharing/relay.js', 'sharing/sharing.js', 'sharing/sessions.js'] },
    'writer-lookup': { stage: 4, files: ['writer/writer-sources.js', 'writer/writer-lookup.js'] },
    'bb-preview': { stage: 4, files: ['courses/bb-preview.js'] },
    papers: { stage: 4, files: ['writer/writer-styles.js', 'writer/writer-papers.js'] },
    blocklist: { stage: 4, files: ['mods/blocklist.js'] },
    modchannel: { stage: 4, files: ['sharing/relay.js', 'sharing/sharing.js', 'mods/modchannel.js'] },
    google: { stage: 4, files: ['background/oauth.js', 'background/google-config.js', 'background/google.js'] },
    drive: { stage: 4, files: ['documents/doc-kinds.js', 'documents/drive.js'] },
    'drive-sync': { stage: 4, files: ['documents/drive-sync.js'] },
    'drive-store': { stage: 4, files: ['background/drive-store.js'] },
    zip: { stage: 4, files: ['core/zip.js'] },
    // The storage broker's (BROKER_FILES in background.js), one group per kind of write.
    'broker:classes': { stage: 4, files: ['planner/classes.js'] },
    'broker:syllabus': { stage: 4, files: ['planner/classes.js', 'planner/syllabus.js'] },
    'broker:gpa': { stage: 4, files: ['planner/gradecalc.js'] },
    'broker:whatif': { stage: 4, files: ['planner/gradecalc.js'] },
    'broker:gpaterms': { stage: 4, files: ['planner/gradecalc.js', 'planner/gpa.js'] },
    'broker:insights': { stage: 4, files: ['planner/gradecalc.js', 'planner/insights.js'] },
    'broker:pet': { stage: 4, files: ['planner/gradecalc.js', 'planner/insights.js'] },
    'broker:petSprites': { stage: 4, files: ['looks/media.js'] },
    'broker:drafts': { stage: 4, files: ['writer/drafts.js'] },
    'broker:backup': { stage: 4, files: ['ai/memory.js', 'planner/gradecalc.js', 'planner/insights.js', 'planner/gpa.js', 'planner/classes.js', 'sharing/relay.js', 'sharing/sharing.js', 'sharing/sessions.js', 'background/backup.js'] },
    'broker:mods': { stage: 4, files: ['core/zip.js', 'mods/modapi.js', 'mods/modwidget.js', 'ai/schema.js', 'mods/modtools.js', 'mods/modbundle.js', 'mods/blocklist.js'] },
    'broker:modwidget': { stage: 4, files: ['planner/gradecalc.js'] },
    'broker:media': { stage: 4, files: ['looks/media.js'] },
  };
  const nested = {
    'mods/modbroker.js': ['looks/media.js'],
    'mods/modbundle.js': ['looks/media.js'],
    'ai/agent/js.js': ['vendor/quickjs/quickjs.js'],
  };
  // Sets of groups that one helper in background.js reaches (sessions(), openPapers(), mcpCore(), mcpEnsure(), openDriveSync()).
  const bundles = {
    '@sessions': ['sessions', 'media'],
    '@papers': ['papers', 'doc-files'],
    '@mcp': ['mcp', 'papers', 'doc-files'],
    '@link': ['agents', 'grants', 'mcp', 'papers', 'doc-files'],
    '@rime': ['ai', 'memory-manager', 'mcp', 'papers', 'doc-files'],
    '@drive-sync': ['google', 'drive', 'drive-sync', 'memory', 'drive-store', 'broker:backup', 'media', 'zip', 'papers', 'doc-files'],
    '@channels': ['broker:mods', 'modchannel', 'sessions', 'media', 'blocklist'],
  };
  // runtime.onMessage by message type (or the message itself, for the plain strings), every type background.js answers: [] loads
  // nothing. rules: what a type alone doesn't say.
  const messages = {
    // The storage broker (BROKER in background.js), 'glaze:<name>'.
    'glaze:look': [], 'glaze:looks': [], 'glaze:courseName': [], 'glaze:widgetTimer': [], 'glaze:folders': [], 'glaze:pet': ['broker:pet'],
    'glaze:petSprites': ['broker:petSprites'], 'glaze:gradescope': [], 'glaze:cards': [], 'glaze:nav': [], 'glaze:navbar': [], 'glaze:navbarItems': [],
    'glaze:setup': [], 'glaze:todo': [], 'glaze:notes': [], 'glaze:seen': [], 'glaze:place': [], 'glaze:remind': [], 'glaze:drafts': ['broker:drafts'],
    'glaze:classes': ['broker:classes'], 'glaze:stickers': [], 'glaze:rotate': [], 'glaze:syllabus': ['broker:syllabus'], 'glaze:gpa': ['broker:gpa'],
    'glaze:whatif': ['broker:whatif'], 'glaze:gpaterms': ['broker:gpaterms'], 'glaze:insights': ['broker:insights'], 'glaze:widgetLayout': [],
    'glaze:sidebar': [], 'glaze:notesapp': [], 'glaze:backup': ['broker:backup', 'doc-files', 'media'], 'glaze:mods': ['broker:mods'],
    'glaze:media': ['broker:media'], 'glaze:sessions': ['@sessions'],
    // The rest, by area.
    'glaze:keptFile': ['media'], 'glaze:lottie': ['media', 'modbroker'], 'glaze:remoteMedia': ['media', 'modbroker'], 'glaze:history-checkpoint': ['media'],
    'glaze:mod': ['modbroker', 'broker:modwidget'], 'glaze:modpage': ['modbroker', 'broker:modwidget'], 'glaze:blocklist': ['blocklist'],
    'glaze:modchannel': ['@channels'], 'glaze:load': [],
    'glaze:sites': ['mcp-assign', 'memory'],
    'glaze:writer-lookup': ['writer-lookup'], 'glaze:writerPapers': ['@papers'], 'glaze:writerSubmit': ['@papers'], 'glaze:writer': [], 'glaze:reader': [], 'glaze:papers': [],
    'glaze:bb-preview': ['bb-preview'],
    'glaze:memory': ['memory', '@rime'], 'glaze:rime': ['@rime'], 'glaze:ai-config': ['ai'], 'glaze:mcp-config': ['mcp-assign', '@link'], 'glaze:mcp-ask': [],
    'glaze:gcal': ['google'], 'glaze:google': ['google', 'drive'], 'glaze:drive': ['google', 'drive'], 'glaze:driveSync': ['@drive-sync'],
    'glaze:quick-ticket': [], 'glaze:sessions-open': [], 'glaze:settings-ticket': [], 'glaze:settings-claim': [], 'glaze:settings-action': [], 'glaze:settings-tab': [],
    'glaze:settings-at': [], 'glaze:landed': [], 'glaze:ultraMine': [], 'glaze:ultraCopy': [], 'glaze:consent': [], 'glaze:local': [], 'glaze:allow': [],
    'glaze:allow-init': [], 'glaze:allow-tab': [], 'glaze:allow-answer': [], 'glaze:here': [], 'glaze:canvas-view': [], 'glaze:attempt-kind': [], 'glaze:snap': [],
    'glaze:gradescope-page': [], 'glaze:pearson-math': [], 'glaze:pearson-embed': [],
    options: [], papers: [], 'clear-history': [], canvas: [], moodle: [], ultra: [],
  };
  const rules = [
    { type: 'glaze:load', includes: { files: 'mods/page/mods.js' }, groups: ['blocklist', '@channels'] }, // a page about to run mods
    { has: 'gallery', groups: ['media'] }, { has: 'galleryMod', groups: ['broker:mods', 'blocklist'] }, // the Looks and mods galleries
  ];
  // runtime.onConnect by port name.
  const ports = {
    'glaze:docFiles': ['doc-files'], 'glaze:quick': ['@sessions'], 'glaze:sessions': ['@sessions'], 'glaze:ask': ['memory', '@rime'], 'glaze:ask-writer': [],
    'glaze:local': ['ai'], 'glaze:ai': ['ai'], 'glaze:mcp-writer': ['mcp-writer'], 'glaze:drive': ['google', 'drive', '@papers'], 'canvas-zip': [],
  };
  // alarms.onAlarm by name prefix; storage.onChanged by area and key.
  const alarms = { 'gz-models:': ['model-updates', 'ai'], 'gz-rime:': ['@rime'] };
  const storage = [
    { area: 'local', keys: ['lookHistory', 'lookFavorites'], groups: ['media'] },
    { area: 'sync', keys: ['lookX', 'colors', 'preset', 'auto', 'look', 'bg', 'parts'], groups: ['media'] },
    { area: 'local', keys: ['ai'], groups: ['@rime'] },
    { area: 'local', keys: ['mcp'], groups: ['@link'] },
    { area: 'sync', keys: ['enabled'], groups: ['@rime', '@link'] },
  ];
  return { groups, nested, bundles, messages, rules, ports, alarms, storage };
})();
if (typeof module !== 'undefined') module.exports = GZ_LAZY_ROUTES;
