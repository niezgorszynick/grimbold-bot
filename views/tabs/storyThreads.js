// views/tabs/storyThreads.js — "Story Threads" tab (DMs only): the board of
// storylines and their quests, filled in by public/story-threads.js.

'use strict';

module.exports = function renderStoryThreadsTab() {
  return `
    <section class="card story-card">
      <div id="story-threads">Loading the board…</div>
    </section>
    <script src="/admin/assets/story-threads.js" defer></script>`;
};
