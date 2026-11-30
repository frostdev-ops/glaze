// The worker already served the install. Observe that version across its stop and the editor's next list request.
module.exports = async function listAfterRestart(context, editor, workerURL, send) {
  await editor.waitForFunction(() => ['preview', 'backdrop'].every((id) =>
    document.getElementById(id)?.contentDocument?.documentElement?.dataset.previewReady === 'true'));

  const cdp = await context.newCDPSession(editor), states = [];
  let versionId;
  cdp.on('ServiceWorker.workerVersionUpdated', ({ versions }) => {
    for (const version of versions) {
      if (version.scriptURL !== workerURL || version.status !== 'activated') continue;
      versionId ??= version.versionId;
      if (version.versionId === versionId) states.push(version.runningStatus);
    }
  });
  const waitFor = async (ready, expected) => {
    const end = Date.now() + 8000;
    while (!ready()) {
      if (Date.now() >= end) throw new Error(`Waiting for ${workerURL} (${versionId ?? 'unknown version'}) to report ${expected}; saw [${states.join(', ')}]`);
      await new Promise((resolve) => setTimeout(resolve, 40));
    }
  };

  try {
    await cdp.send('ServiceWorker.enable');
    await waitFor(() => states.length, 'its initial state');
    let stoppedAt = states.length - 1;
    if (states[stoppedAt] !== 'stopped') {
      const before = states.length;
      await cdp.send('ServiceWorker.stopWorker', { versionId });
      await waitFor(() => states.includes('stopped', before), 'stopped');
      stoppedAt = states.indexOf('stopped', before);
    }
    let timer;
    const reply = await Promise.race([
      send({ op: 'list' }),
      new Promise((resolve) => { timer = setTimeout(() => resolve('no answer in 15 s'), 15000); }),
    ]).finally(() => clearTimeout(timer));
    await waitFor(() => states.includes('running', stoppedAt + 1), 'running');
    return reply;
  } finally {
    await cdp.detach();
  }
};
