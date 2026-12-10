// public/post-files.js — Files attached to a post in Discord, for the message
// boxes made with DiscordEditor (the character sheet's and the adventure
// table's "Speak in Discord", the NPC voice page). A 📎 button in the
// formatting bar, dropping files on the box and pasting images all add them;
// each shows as a preview with ✕. Images, PDFs, text and audio; up to 4
// files, 10 MB each. The server checks the same (postFiles.js).
//
// window.PostFiles.attach(editor, { onChange }) →
//   { node, hasFiles(), count(), upload(onProgress) → Promise<[fileId]>,
//     clear(), previewNode({ inCard, besideCard }) }
// node: the previews, to place under the editor. upload sends each file in
// pieces (/api/post-files) and gives the ids the post names in fileIds; a
// file already sent keeps its id, so a failed post can be retried.

(function (global) {
  const MAX_FILES = 4;
  const MAX_BYTES = 10 * 1024 * 1024;
  const TYPES = /^(image\/(png|jpe?g|gif|webp)|application\/pdf|text\/(plain|markdown|csv)|audio\/.+)$/i;
  const EXTENSIONS = /\.(png|jpe?g|gif|webp|pdf|txt|md|markdown|csv|mp3|ogg|oga|wav|webm|m4a|aac|flac)$/i;
  const isImage = file => /^image\/(png|jpe?g|gif|webp)$/i.test(file.type);
  const icon = file => (isImage(file) ? '🖼' : /pdf/i.test(file.type) || /\.pdf$/i.test(file.name) ? '📄' : /^audio\//i.test(file.type) ? '🎵' : '📝');
  const size = bytes => (bytes < 1024 * 1024 ? Math.max(1, Math.round(bytes / 1024)) + ' KB' : (bytes / 1024 / 1024).toFixed(1) + ' MB');

  function el(tag, attrs, children) {
    const node = document.createElement(tag);
    Object.entries(attrs || {}).forEach(([key, value]) => {
      if (value === undefined || value === null || value === false) return;
      if (key === 'text') node.textContent = value;
      else if (key === 'className') node.className = value;
      else node.setAttribute(key, value === true ? '' : value);
    });
    [].concat(children || []).forEach(child => { if (child !== null && child !== undefined && child !== false) node.append(child); });
    return node;
  }

  async function json(response, fallback) {
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || fallback);
    return result;
  }

  // One file to the server, in pieces → its id.
  async function send(file, onProgress) {
    const start = await json(await fetch('/api/post-files', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: file.name, size: file.size, type: file.type })
    }), 'Could not upload ' + file.name + '.');
    for (let offset = 0; offset < file.size; offset += start.pieceBytes) {
      const piece = file.slice(offset, offset + start.pieceBytes);
      await json(await fetch('/api/post-files/' + start.fileId + '/pieces?offset=' + offset, {
        method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: piece
      }), 'Could not upload ' + file.name + '.');
      if (onProgress) onProgress(Math.min(file.size, offset + piece.size));
    }
    return start.fileId;
  }

  function attach(editor, { onChange } = {}) {
    // [{ file, url, id }]: url for an image's preview, id once uploaded.
    let items = [];
    const strip = el('div', { className: 'pf-strip', hidden: true });
    const note = el('small', { className: 'pf-note', role: 'status' });
    const node = el('div', { className: 'pf' }, [strip, note]);
    const input = el('input', { type: 'file', multiple: true, hidden: true, accept: 'image/png,image/jpeg,image/gif,image/webp,application/pdf,text/plain,text/markdown,text/csv,audio/*,.md,.csv,.txt,.pdf,.mp3,.ogg,.wav,.m4a,.flac' });
    const button = el('button', { type: 'button', className: 'dc-tool dc-tool-attach', title: 'Attach files (or drop or paste them in): images, PDF, text, audio; up to 4, 10 MB each', 'aria-label': 'Attach files', text: '📎' });
    button.addEventListener('mousedown', event => event.preventDefault());
    button.addEventListener('click', () => input.click());
    input.addEventListener('change', () => { add([...input.files]); input.value = ''; });
    const toolbar = editor.node.querySelector('.dc-toolbar');
    (toolbar || editor.node).append(button, input);

    function changed() {
      render();
      if (onChange) onChange();
    }

    function add(files) {
      const problems = [];
      for (const file of files) {
        if (items.length >= MAX_FILES) { problems.push('up to ' + MAX_FILES + ' files in one post'); break; }
        if (!(TYPES.test(file.type) || EXTENSIONS.test(file.name))) { problems.push(file.name + ': only images, PDFs, text and audio'); continue; }
        if (file.size > MAX_BYTES) { problems.push(file.name + ' is over 10 MB'); continue; }
        if (!file.size) { problems.push(file.name + ' is empty'); continue; }
        const name = file.name || (isImage(file) ? 'pasted-image.' + (file.type.split('/')[1] || 'png').replace('jpeg', 'jpg') : 'file');
        const named = name === file.name ? file : new File([file], name, { type: file.type });
        items.push({ file: named, url: isImage(named) ? URL.createObjectURL(named) : null, id: null });
      }
      note.textContent = problems.length ? 'Not attached: ' + problems.join('; ') + '.' : '';
      changed();
    }
    editor.onFiles(add);

    // Dropping on the box's edges and toolbar too (the box itself hands its drops to add).
    editor.node.addEventListener('dragover', event => {
      if (event.dataTransfer && [...event.dataTransfer.types].includes('Files')) { event.preventDefault(); editor.node.classList.add('pf-over'); }
    });
    editor.node.addEventListener('dragleave', () => editor.node.classList.remove('pf-over'));
    editor.node.addEventListener('drop', event => {
      editor.node.classList.remove('pf-over');
      if (event.defaultPrevented || !event.dataTransfer || !event.dataTransfer.files.length) return;
      event.preventDefault();
      add([...event.dataTransfer.files]);
    });

    function remove(item) {
      if (item.url) URL.revokeObjectURL(item.url);
      items = items.filter(entry => entry !== item);
      changed();
    }

    function render() {
      strip.hidden = !items.length;
      strip.replaceChildren(...items.map(item => {
        const close = el('button', { type: 'button', className: 'pf-remove', title: 'Remove ' + item.file.name, 'aria-label': 'Remove ' + item.file.name, text: '✕' });
        close.addEventListener('click', () => remove(item));
        return el('div', { className: 'pf-item' + (item.url ? ' is-image' : '') }, [
          item.url ? el('img', { src: item.url, alt: item.file.name }) : el('span', { className: 'pf-icon', text: icon(item.file) }),
          el('span', { className: 'pf-name', title: item.file.name, text: item.file.name }),
          el('span', { className: 'pf-size', text: size(item.file.size) }),
          close
        ]);
      }));
    }

    // For a Discord preview: the pictures, then a chip per other file (or
    // null). Grimbold's card shows the first picture inside it (inCard) and
    // the rest of the files under it (besideCard).
    function previewNode({ inCard = false, besideCard = false } = {}) {
      const firstImage = items.find(item => item.url);
      const chosen = inCard ? (firstImage ? [firstImage] : []) : besideCard ? items.filter(item => item !== firstImage) : items;
      if (!chosen.length) return null;
      return el('div', { className: 'dp-files' }, chosen.map(item => (item.url
        ? el('img', { className: 'dp-file-image', src: item.url, alt: item.file.name })
        : el('div', { className: 'dp-file' }, [el('span', { text: icon(item.file) }), el('span', { text: item.file.name }), el('small', { text: size(item.file.size) })]))));
    }

    async function upload(onProgress) {
      const total = items.reduce((sum, item) => sum + item.file.size, 0);
      let done = 0;
      for (const item of items) {
        if (!item.id) item.id = await send(item.file, sent => { if (onProgress) onProgress(Math.round(((done + sent) / total) * 100)); });
        done += item.file.size;
      }
      return items.map(item => item.id);
    }

    return {
      node,
      hasFiles: () => items.length > 0,
      count: () => items.length,
      upload,
      previewNode,
      clear: () => { items.forEach(item => item.url && URL.revokeObjectURL(item.url)); items = []; note.textContent = ''; changed(); }
    };
  }

  global.PostFiles = { attach };
})(window);
