/**
 * popup.js — AI Bookmark Assistant
 * Handles UI logic, API key storage, multi-select bookmark tree,
 * structured AI response with review flow (deletions, duplicates, moves),
 * clipboard operations, and safe import.
 */

'use strict';

// ═══════════════════════════════════════════════════════════════
// Constants
// ═══════════════════════════════════════════════════════════════

const SYSTEM_PROMPT = `Tu es un assistant de gestion de favoris Chrome. Tu reçois une arborescence de favoris au format JSON et une instruction utilisateur.

Tu dois répondre avec un OBJET JSON (pas un tableau) contenant :

{
  "result": [ ... ],
  "deletions": [ ... ],
  "duplicates": [ ... ],
  "moves": [ ... ]
}

DÉTAIL DES CHAMPS :

1. "result" (obligatoire) : le tableau réorganisé final des favoris, APRÈS avoir appliqué toutes les suppressions, fusions de doublons et déplacements.
   - Chaque favori : {"title": "...", "url": "..."}
   - Chaque dossier : {"title": "Nom Dossier", "children": [...]}

2. "deletions" (obligatoire, tableau vide si aucune) : liste des favoris que tu proposes de supprimer.
   - Format : {"title": "...", "url": "...", "reason": "Explication courte"}

3. "duplicates" (obligatoire, tableau vide si aucun) : liste des doublons détectés.
   - Format : {"keep": {"title": "...", "url": "...", "folder": "Nom dossier"}, "remove": {"title": "...", "url": "...", "folder": "Nom dossier"}, "reason": "Explication"}
   - "keep" = celui que tu gardes dans "result", "remove" = celui que tu retires

4. "moves" (obligatoire, tableau vide si aucun) : liste des favoris déplacés d'un dossier à un autre.
   - Format : {"title": "...", "url": "...", "from": "Ancien dossier", "to": "Nouveau dossier", "reason": "Explication"}

RÈGLES STRICTES :
- CONSERVER LES DOSSIERS RACINES : L'arborescence dans "result" DOIT obligatoirement conserver les mêmes dossiers racines que ceux fournis en entrée. Tu dois réorganiser le contenu À L'INTÉRIEUR de ces dossiers (ou créer des sous-dossiers), mais ne pas modifier ou supprimer la racine elle-même.
- NE JAMAIS inclure de champs Chrome metadata : dateAdded, id, parentId, index, dateGroupModified, dateLastUsed
- Les URLs doivent être des URLs brutes (pas de format markdown [text](url))
- Répondre UNIQUEMENT avec le JSON, sans explication, sans markdown, sans backticks
- La réponse doit être un objet JSON valide à la racine : { ... }`;

const DEFAULT_PROMPT = `Vérifie chaque lien et chaque favori :
- Vérifie que les liens sont à leur place dans les bons dossiers thématiques
- Identifie et supprime les doublons (même URL)
- Propose et crée de nouveaux dossiers si nécessaire pour une meilleure organisation
- Regroupe les favoris orphelins ou mal classés dans des catégories pertinentes`;

const MODELS = {
  gemini: [
    { value: 'gemini-2.0-flash', label: 'Gemini 2.0 Flash (rapide)' },
    { value: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash (équilibré)' },
    { value: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro (puissant)' },
  ],
  openai: [
    { value: 'gpt-4o-mini', label: 'GPT-4o Mini (économique)' },
    { value: 'gpt-4o', label: 'GPT-4o (puissant)' },
    { value: 'gpt-4.1-mini', label: 'GPT-4.1 Mini' },
    { value: 'gpt-4.1', label: 'GPT-4.1' },
  ],
};

// ═══════════════════════════════════════════════════════════════
// DOM References
// ═══════════════════════════════════════════════════════════════

const $ = (sel) => document.querySelector(sel);
const dom = {
  apiProvider:       $('#apiProvider'),
  apiModel:          $('#apiModel'),
  apiKeyInput:       $('#apiKeyInput'),
  btnSaveKey:        $('#btnSaveKey'),
  btnDeleteKey:      $('#btnDeleteKey'),
  apiBadge:          $('#apiBadge'),
  folderTree:        $('#folderTree'),
  selectionCount:    $('#selectionCount'),
  btnSelectAll:      $('#btnSelectAll'),
  btnDeselectAll:    $('#btnDeselectAll'),
  btnExpandAll:      $('#btnExpandAll'),
  btnCollapseAll:    $('#btnCollapseAll'),
  promptProfileSelect:$('#promptProfileSelect'),
  btnSaveProfile:    $('#btnSaveProfile'),
  btnDeleteProfile:  $('#btnDeleteProfile'),
  userPrompt:        $('#userPrompt'),
  btnCopyPayload:    $('#btnCopyPayload'),
  btnExecuteApi:     $('#btnExecuteApi'),
  responseTextarea:  $('#responseTextarea'),
  validationMsg:     $('#validationMsg'),
  btnImportResponse: $('#btnImportResponse'),
  reviewSection:     $('#reviewSection'),
  reviewSummary:     $('#reviewSummary'),
  reviewCards:       $('#reviewCards'),
  btnToggleDiff:     $('#btnToggleDiff'),
  diffView:          $('#diffView'),
  diffLeft:          $('#diffLeft'),
  diffRight:         $('#diffRight'),
  btnConfirmReview:  $('#btnConfirmReview'),
  logArea:           $('#logArea'),
  statusBar:         $('#statusBar'),
  statusText:        $('#statusText'),
  statusSpinner:     $('#statusSpinner'),
};

// ═══════════════════════════════════════════════════════════════
// State
// ═══════════════════════════════════════════════════════════════

let currentApiKey = null;
let currentProvider = 'gemini';
let currentModel = null;
let parsedResponse = null;       // { type: 'structured'|'plain', result, deletions, duplicates, moves }
let reviewDecisions = {};        // { 'del-0': 'approve'|'reject', 'dup-0': 'keepA'|'keepB'|'both', 'mov-0': 'approve'|'reject' }
let originalBookmarks = [];      // Snapshot of the source bookmarks
let customProfiles = {};         // Custom prompt profiles
let isDiffVisible = false;       // Diff toggle state
let diffCollapsedPaths = new Set(); // Stores paths of collapsed folders in Diff view

// ═══════════════════════════════════════════════════════════════
// Initialization
// ═══════════════════════════════════════════════════════════════

document.addEventListener('DOMContentLoaded', async () => {
  initCollapsibleSections();
  await loadSettings();
  await loadProfiles();
  await loadBookmarkTree();
  bindEvents();
});

// ═══════════════════════════════════════════════════════════════
// Collapsible Sections
// ═══════════════════════════════════════════════════════════════

function initCollapsibleSections() {
  document.querySelectorAll('.section-header').forEach((header) => {
    header.addEventListener('click', () => {
      const targetId = header.getAttribute('data-target');
      const body = document.getElementById(targetId);
      if (body) {
        const collapsed = body.classList.toggle('hidden');
        header.classList.toggle('collapsed', collapsed);
        header.setAttribute('aria-expanded', String(!collapsed));
      }
    });
  });
}

// ═══════════════════════════════════════════════════════════════
// Settings (API Key + Provider)
// ═══════════════════════════════════════════════════════════════

async function loadSettings() {
  const data = await chrome.storage.local.get(['apiKey', 'apiProvider', 'apiModel']);
  currentProvider = data.apiProvider || 'gemini';
  dom.apiProvider.value = currentProvider;
  populateModels(currentProvider);

  if (data.apiModel) {
    currentModel = data.apiModel;
    dom.apiModel.value = currentModel;
  }

  if (data.apiKey) {
    currentApiKey = data.apiKey;
    dom.apiKeyInput.value = '••••••••••••••••';
    setApiBadge(true);
    dom.btnExecuteApi.disabled = false;
  } else {
    setApiBadge(false);
    dom.btnExecuteApi.disabled = true;
  }
}

function populateModels(provider) {
  const models = MODELS[provider] || [];
  dom.apiModel.innerHTML = '';
  models.forEach((m) => {
    const opt = document.createElement('option');
    opt.value = m.value;
    opt.textContent = m.label;
    dom.apiModel.appendChild(opt);
  });
  if (models.length > 0 && !currentModel) {
    currentModel = models[0].value;
  }
}

async function saveApiKey() {
  const key = dom.apiKeyInput.value.trim();
  if (!key || key === '••••••••••••••••') {
    showStatus('Veuillez entrer une clé API valide', 'error');
    return;
  }
  const provider = dom.apiProvider.value;
  const model = dom.apiModel.value;
  await chrome.storage.local.set({ apiKey: key, apiProvider: provider, apiModel: model });
  currentApiKey = key;
  currentProvider = provider;
  currentModel = model;
  dom.apiKeyInput.value = '••••••••••••••••';
  setApiBadge(true);
  dom.btnExecuteApi.disabled = false;
  showStatus('Clé API sauvegardée ✓', 'success');
}

async function deleteApiKey() {
  await chrome.storage.local.remove(['apiKey']);
  currentApiKey = null;
  dom.apiKeyInput.value = '';
  setApiBadge(false);
  dom.btnExecuteApi.disabled = true;
  showStatus('Clé API supprimée', 'info');
}

function setApiBadge(saved) {
  if (saved) {
    dom.apiBadge.className = 'api-badge saved';
    dom.apiBadge.textContent = '✓ Clé enregistrée';
  } else {
    dom.apiBadge.className = 'api-badge none';
    dom.apiBadge.textContent = '✗ Aucune clé';
  }
}

// ═══════════════════════════════════════════════════════════════
// Prompt Profiles
// ═══════════════════════════════════════════════════════════════

const DEFAULT_PROFILE_NAME = "Nettoyage standard";

async function loadProfiles() {
  const data = await chrome.storage.local.get(['customProfiles', 'lastUsedProfile']);
  customProfiles = data.customProfiles || {
    [DEFAULT_PROFILE_NAME]: DEFAULT_PROMPT
  };
  
  if (!customProfiles[DEFAULT_PROFILE_NAME]) {
    customProfiles[DEFAULT_PROFILE_NAME] = DEFAULT_PROMPT;
  }
  
  populateProfileSelect(data.lastUsedProfile || DEFAULT_PROFILE_NAME);
}

function populateProfileSelect(selectedName) {
  dom.promptProfileSelect.innerHTML = '';
  Object.keys(customProfiles).forEach(name => {
    const opt = document.createElement('option');
    opt.value = name;
    opt.textContent = name;
    dom.promptProfileSelect.appendChild(opt);
  });
  
  if (customProfiles[selectedName]) {
    dom.promptProfileSelect.value = selectedName;
    dom.userPrompt.value = customProfiles[selectedName];
  } else {
    dom.promptProfileSelect.value = DEFAULT_PROFILE_NAME;
    dom.userPrompt.value = customProfiles[DEFAULT_PROFILE_NAME];
  }
}

async function saveProfile() {
  const defaultName = dom.promptProfileSelect.value !== DEFAULT_PROFILE_NAME ? dom.promptProfileSelect.value : '';
  const name = prompt("Nom du profil d'instructions (nouveau ou existant) :", defaultName);
  if (!name || !name.trim()) return;
  const safeName = name.trim();
  
  if (safeName === DEFAULT_PROFILE_NAME) {
    showStatus("Impossible d'écraser le profil par défaut", 'error');
    return;
  }
  
  customProfiles[safeName] = dom.userPrompt.value;
  await chrome.storage.local.set({ customProfiles, lastUsedProfile: safeName });
  populateProfileSelect(safeName);
  showStatus(`Profil "${safeName}" enregistré ✓`, 'success');
}

async function deleteProfile() {
  const name = dom.promptProfileSelect.value;
  if (name === DEFAULT_PROFILE_NAME) {
    showStatus("Impossible de supprimer le profil par défaut", 'error');
    return;
  }
  if (!confirm(`Supprimer le profil "${name}" ?`)) return;
  
  delete customProfiles[name];
  await chrome.storage.local.set({ customProfiles, lastUsedProfile: DEFAULT_PROFILE_NAME });
  populateProfileSelect(DEFAULT_PROFILE_NAME);
  showStatus(`Profil supprimé`, 'info');
}

// ═══════════════════════════════════════════════════════════════
// Bookmark Tree (Multi-select with checkboxes)
// ═══════════════════════════════════════════════════════════════

async function loadBookmarkTree() {
  try {
    const tree = await chrome.bookmarks.getTree();
    dom.folderTree.innerHTML = '';
    renderTreeNode(tree[0], dom.folderTree, 0);
    updateSelectionCount();
  } catch (err) {
    console.error('Failed to load bookmarks:', err);
    dom.folderTree.innerHTML = '<div class="empty-state">Erreur de chargement</div>';
  }
}

function renderTreeNode(node, container, depth) {
  if (!node.children) return;

  const childFolders = node.children.filter((c) => !c.url);
  const childBookmarks = node.children.filter((c) => c.url);

  if (node.id === '0') {
    for (const child of node.children) {
      renderTreeNode(child, container, 0);
    }
    return;
  }

  const itemCount = childBookmarks.length;

  const item = document.createElement('div');
  item.className = 'tree-item';
  item.style.paddingLeft = `${8 + depth * 18}px`;

  const toggle = document.createElement('span');
  toggle.className = 'toggle' + (childFolders.length === 0 ? ' no-children' : '');
  toggle.textContent = '▼';

  const checkbox = document.createElement('input');
  checkbox.type = 'checkbox';
  checkbox.dataset.folderId = node.id;
  checkbox.dataset.folderTitle = node.title || 'Sans titre';

  const label = document.createElement('span');
  label.className = 'folder-label';
  label.textContent = '📁 ' + (node.title || 'Sans titre');

  const badge = document.createElement('span');
  badge.className = 'badge';
  badge.textContent = itemCount > 0 ? `${itemCount}` : '';
  badge.title = `${itemCount} favori(s) direct(s)`;
  if (itemCount === 0) badge.style.display = 'none';

  item.appendChild(toggle);
  item.appendChild(checkbox);
  item.appendChild(label);
  item.appendChild(badge);
  container.appendChild(item);

  const childrenContainer = document.createElement('div');
  childrenContainer.className = 'tree-children';
  container.appendChild(childrenContainer);

  for (const child of childFolders) {
    renderTreeNode(child, childrenContainer, depth + 1);
  }

  toggle.addEventListener('click', (e) => {
    e.stopPropagation();
    toggle.classList.toggle('collapsed');
    childrenContainer.classList.toggle('collapsed');
  });

  label.addEventListener('click', (e) => {
    e.stopPropagation();
    checkbox.checked = !checkbox.checked;
    onCheckboxChanged(checkbox, childrenContainer);
  });

  checkbox.addEventListener('change', () => {
    onCheckboxChanged(checkbox, childrenContainer);
  });
}

function onCheckboxChanged(checkbox, childrenContainer) {
  const checked = checkbox.checked;
  const descendantCheckboxes = childrenContainer.querySelectorAll('input[type="checkbox"]');
  for (const cb of descendantCheckboxes) {
    cb.checked = checked;
  }
  updateSelectionCount();
}

function updateSelectionCount() {
  const allCheckboxes = dom.folderTree.querySelectorAll('input[type="checkbox"]');
  const checked = dom.folderTree.querySelectorAll('input[type="checkbox"]:checked');
  dom.selectionCount.textContent = `${checked.length} / ${allCheckboxes.length} sélectionné(s)`;
}

function getSelectedFolderIds() {
  const checkedBoxes = dom.folderTree.querySelectorAll('input[type="checkbox"]:checked');
  const checkedIds = new Set();
  for (const cb of checkedBoxes) {
    checkedIds.add(cb.dataset.folderId);
  }
  const prunedIds = new Set(checkedIds);
  for (const cb of checkedBoxes) {
    const treeChildren = cb.closest('.tree-item')?.parentElement;
    if (!treeChildren) continue;
    const parentItem = treeChildren.previousElementSibling;
    if (!parentItem || !parentItem.classList.contains('tree-item')) continue;
    const parentCb = parentItem.querySelector('input[type="checkbox"]');
    if (parentCb && parentCb.checked) {
      prunedIds.delete(cb.dataset.folderId);
    }
  }
  return [...prunedIds];
}

function selectAllFolders() {
  dom.folderTree.querySelectorAll('input[type="checkbox"]').forEach((cb) => { cb.checked = true; });
  updateSelectionCount();
}
function deselectAllFolders() {
  dom.folderTree.querySelectorAll('input[type="checkbox"]').forEach((cb) => { cb.checked = false; });
  updateSelectionCount();
}
function expandAllFolders() {
  dom.folderTree.querySelectorAll('.tree-children').forEach((c) => { c.classList.remove('collapsed'); });
  dom.folderTree.querySelectorAll('.toggle').forEach((t) => { t.classList.remove('collapsed'); });
}
function collapseAllFolders() {
  dom.folderTree.querySelectorAll('.tree-children').forEach((c) => { c.classList.add('collapsed'); });
  dom.folderTree.querySelectorAll('.toggle').forEach((t) => {
    if (!t.classList.contains('no-children')) t.classList.add('collapsed');
  });
}

// ═══════════════════════════════════════════════════════════════
// URL Cleaning
// ═══════════════════════════════════════════════════════════════

/**
 * Strips markdown link syntax [text](url) → url
 */
function cleanUrl(url) {
  if (!url || typeof url !== 'string') return url;
  const match = url.match(/\[.*?\]\((.*?)\)/);
  return match ? match[1] : url;
}

/**
 * Recursively cleans markdown URLs from a bookmark array.
 */
function cleanMarkdownUrls(items) {
  if (!Array.isArray(items)) return items;
  for (const item of items) {
    if (item.url) item.url = cleanUrl(item.url);
    if (item.children) cleanMarkdownUrls(item.children);
  }
  return items;
}

/**
 * Cleans URLs in review items (deletions, duplicates, moves).
 */
function cleanReviewUrls(data) {
  if (data.deletions) {
    for (const d of data.deletions) { if (d.url) d.url = cleanUrl(d.url); }
  }
  if (data.duplicates) {
    for (const d of data.duplicates) {
      if (d.keep?.url) d.keep.url = cleanUrl(d.keep.url);
      if (d.remove?.url) d.remove.url = cleanUrl(d.remove.url);
    }
  }
  if (data.moves) {
    for (const m of data.moves) { if (m.url) m.url = cleanUrl(m.url); }
  }
}

// ═══════════════════════════════════════════════════════════════
// Payload Generation
// ═══════════════════════════════════════════════════════════════

async function getBookmarksFromFolder(folderId) {
  const results = await chrome.bookmarks.getChildren(folderId);
  const items = [];
  for (const node of results) {
    if (node.url) {
      items.push({ title: node.title, url: node.url });
    } else {
      const children = await getBookmarksFromFolder(node.id);
      items.push({ title: node.title, children });
    }
  }
  return items;
}

async function getBookmarksFromSelection() {
  const folderIds = getSelectedFolderIds();
  if (folderIds.length === 0) return [];
  const result = [];
  for (const folderId of folderIds) {
    const nodes = await chrome.bookmarks.get(folderId);
    if (!nodes || nodes.length === 0) continue;
    const folder = nodes[0];
    const children = await getBookmarksFromFolder(folderId);
    result.push({ title: folder.title || 'Sans titre', children });
  }
  return result;
}

function buildPayload(bookmarks, userPrompt) {
  const rootTitles = bookmarks.map(b => `"${b.title}"`).join(', ');
  return [
    SYSTEM_PROMPT,
    '',
    `⚠️ RAPPEL CRUCIAL : L'arborescence que je te fournis possède les dossiers racines suivants : ${rootTitles}. Tu DOIS conserver ces dossiers à la racine de ton tableau "result".`,
    '',
    '--- ARBORESCENCE ACTUELLE DES FAVORIS (JSON) ---',
    JSON.stringify(bookmarks, null, 2),
    '',
    '--- INSTRUCTION UTILISATEUR ---',
    userPrompt || '(Aucune instruction spécifique)',
  ].join('\n');
}

// ═══════════════════════════════════════════════════════════════
// Clipboard Operations
// ═══════════════════════════════════════════════════════════════

async function copyPayloadToClipboard() {
  const folderIds = getSelectedFolderIds();
  if (folderIds.length === 0) {
    showStatus('Veuillez sélectionner au moins un dossier', 'error');
    return;
  }
  try {
    showStatus('Compilation du payload…', 'info', true);
    const bookmarks = await getBookmarksFromSelection();
    originalBookmarks = bookmarks; // Save snapshot for diff
    const totalItems = countBookmarks(bookmarks);
    if (totalItems === 0) {
      showStatus('Les dossiers sélectionnés sont vides', 'error');
      return;
    }
    const payload = buildPayload(bookmarks, dom.userPrompt.value);
    await navigator.clipboard.writeText(payload);
    showStatus(
      `Payload copié ! (${totalItems} éléments) — Collez dans Gemini/ChatGPT`,
      'success'
    );
  } catch (err) {
    console.error('Clipboard write failed:', err);
    showStatus('Erreur clipboard: ' + err.message, 'error');
  }
}

// ═══════════════════════════════════════════════════════════════
// Direct API Execution
// ═══════════════════════════════════════════════════════════════

async function executeViaApi() {
  const folderIds = getSelectedFolderIds();
  if (folderIds.length === 0) {
    showStatus('Veuillez sélectionner au moins un dossier', 'error');
    return;
  }
  try {
    showStatus('Appel API en cours…', 'info', true);
    dom.btnExecuteApi.disabled = true;

    const bookmarks = await getBookmarksFromSelection();
    originalBookmarks = bookmarks; // Save snapshot for diff
    if (countBookmarks(bookmarks) === 0) {
      showStatus('Les dossiers sélectionnés sont vides', 'error');
      dom.btnExecuteApi.disabled = false;
      return;
    }
    const payload = buildPayload(bookmarks, dom.userPrompt.value);
    const response = await chrome.runtime.sendMessage({ action: 'callApi', payload });

    if (!response.success) {
      showStatus('Erreur API: ' + response.error, 'error');
      dom.btnExecuteApi.disabled = false;
      return;
    }

    // Parse and process the response
    const parsed = parseJsonResponse(response.data);
    if (!parsed) {
      showStatus('La réponse de l\'IA n\'est pas un JSON valide', 'error');
      dom.responseTextarea.value = response.data;
      dom.btnExecuteApi.disabled = false;
      return;
    }

    parsedResponse = parsed;
    processResponse(parsed);
    dom.btnExecuteApi.disabled = false;
  } catch (err) {
    console.error('API execution failed:', err);
    showStatus('Erreur: ' + err.message, 'error');
    dom.btnExecuteApi.disabled = false;
  }
}

// ═══════════════════════════════════════════════════════════════
// Response Parsing & Validation
// ═══════════════════════════════════════════════════════════════

function parseJsonResponse(text) {
  if (!text || typeof text !== 'string') return null;

  let cleaned = text.trim();

  // Strip markdown code fences
  const fenceMatch = cleaned.match(/```(?:json)?\s*\n?([\s\S]*?)\n?\s*```/);
  if (fenceMatch) {
    cleaned = fenceMatch[1].trim();
  }

  try {
    const parsed = JSON.parse(cleaned);

    // STRUCTURED FORMAT: { result: [...], deletions: [...], ... }
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && parsed.result) {
      if (!Array.isArray(parsed.result)) return null;
      cleanMarkdownUrls(parsed.result);
      cleanReviewUrls(parsed);
      if (!validateBookmarkStructure(parsed.result)) return null;
      return {
        type: 'structured',
        result: parsed.result,
        deletions: Array.isArray(parsed.deletions) ? parsed.deletions : [],
        duplicates: Array.isArray(parsed.duplicates) ? parsed.duplicates : [],
        moves: Array.isArray(parsed.moves) ? parsed.moves : [],
      };
    }

    // PLAIN FORMAT: [...] (backward compatibility)
    if (Array.isArray(parsed)) {
      cleanMarkdownUrls(parsed);
      if (!validateBookmarkStructure(parsed)) return null;
      return { type: 'plain', result: parsed, deletions: [], duplicates: [], moves: [] };
    }

    // Single object → wrap
    if (typeof parsed === 'object' && parsed !== null) {
      const arr = [parsed];
      cleanMarkdownUrls(arr);
      return validateBookmarkStructure(arr)
        ? { type: 'plain', result: arr, deletions: [], duplicates: [], moves: [] }
        : null;
    }

    return null;
  } catch {
    return null;
  }
}

function validateBookmarkStructure(items) {
  if (!Array.isArray(items)) return false;
  for (const item of items) {
    if (typeof item !== 'object' || item === null) return false;
    if (typeof item.title !== 'string') return false;
    if (item.url !== undefined && typeof item.url !== 'string') return false;
    if (item.children !== undefined) {
      if (!Array.isArray(item.children)) return false;
      if (!validateBookmarkStructure(item.children)) return false;
    }
    const forbidden = ['dateAdded', 'id', 'parentId', 'index', 'dateGroupModified', 'dateLastUsed'];
    for (const key of forbidden) {
      if (key in item) return false;
    }
  }
  return true;
}

function handleResponseInput() {
  const text = dom.responseTextarea.value.trim();
  if (!text) {
    dom.validationMsg.textContent = '';
    dom.validationMsg.className = 'validation-msg';
    dom.responseTextarea.classList.remove('json-valid', 'json-invalid');
    dom.btnImportResponse.disabled = true;
    parsedResponse = null;
    hideReview();
    return;
  }

  // Fallback if extension was closed and user just pasted
  if (originalBookmarks.length === 0) {
    getBookmarksFromSelection().then((b) => { originalBookmarks = b; });
  }

  const parsed = parseJsonResponse(text);
  if (parsed) {
    const count = countBookmarks(parsed.result);
    const hasReview = parsed.deletions.length + parsed.duplicates.length + parsed.moves.length > 0;
    const reviewText = hasReview
      ? ` | 🔍 ${parsed.deletions.length} suppr. ${parsed.duplicates.length} doublons ${parsed.moves.length} dépl.`
      : '';
    dom.validationMsg.textContent = `✓ JSON valide — ${count} élément(s)${reviewText}`;
    dom.validationMsg.className = 'validation-msg valid';
    dom.responseTextarea.classList.add('json-valid');
    dom.responseTextarea.classList.remove('json-invalid');
    dom.btnImportResponse.disabled = false;
    dom.btnImportResponse.textContent = hasReview ? '🔍 Revue et import' : '📥 Importer la réponse';
    parsedResponse = parsed;
  } else {
    dom.validationMsg.textContent = '✗ JSON invalide ou structure incorrecte';
    dom.validationMsg.className = 'validation-msg invalid';
    dom.responseTextarea.classList.add('json-invalid');
    dom.responseTextarea.classList.remove('json-valid');
    dom.btnImportResponse.disabled = true;
    parsedResponse = null;
    hideReview();
  }
}

function countBookmarks(items) {
  let count = 0;
  for (const item of items) {
    count++;
    if (item.children) count += countBookmarks(item.children);
  }
  return count;
}

// ═══════════════════════════════════════════════════════════════
// Response Processing (Review or Direct Import)
// ═══════════════════════════════════════════════════════════════

function processResponse(parsed) {
  const hasReview = parsed.deletions.length + parsed.duplicates.length + parsed.moves.length > 0;

  if (hasReview) {
    showReview(parsed);
    showStatus(
      `${parsed.deletions.length} suppr. | ${parsed.duplicates.length} doublons | ${parsed.moves.length} dépl. — Validez les modifications`,
      'info'
    );
  } else {
    // No review needed → import directly
    importBookmarks(parsed.result);
  }
}

// ═══════════════════════════════════════════════════════════════
// Review UI
// ═══════════════════════════════════════════════════════════════

function showReview(parsed) {
  reviewDecisions = {};
  dom.reviewSection.classList.add('visible');

  // Summary
  const parts = [];
  if (parsed.deletions.length > 0) {
    parts.push(`<span class="rs-badge rs-del">🗑️ ${parsed.deletions.length} suppression(s)</span>`);
  }
  if (parsed.duplicates.length > 0) {
    parts.push(`<span class="rs-badge rs-dup">📋 ${parsed.duplicates.length} doublon(s)</span>`);
  }
  if (parsed.moves.length > 0) {
    parts.push(`<span class="rs-badge rs-mov">📦 ${parsed.moves.length} déplacement(s)</span>`);
  }
  dom.reviewSummary.innerHTML = parts.join('');

  // Cards
  dom.reviewCards.innerHTML = '';

  // Deletions
  parsed.deletions.forEach((del, i) => {
    const id = `del-${i}`;
    reviewDecisions[id] = 'approve'; // default: approve deletion
    dom.reviewCards.appendChild(createDeleteCard(id, del));
  });

  // Duplicates
  parsed.duplicates.forEach((dup, i) => {
    const id = `dup-${i}`;
    reviewDecisions[id] = 'keepA'; // default: keep AI's choice
    dom.reviewCards.appendChild(createDuplicateCard(id, dup));
  });

  // Moves
  parsed.moves.forEach((mov, i) => {
    const id = `mov-${i}`;
    reviewDecisions[id] = 'approve'; // default: approve move
    dom.reviewCards.appendChild(createMoveCard(id, mov));
  });

  dom.btnConfirmReview.disabled = false;
}

function hideReview() {
  dom.reviewSection.classList.remove('visible');
  dom.reviewCards.innerHTML = '<div class="empty-state">Aucune modification à valider</div>';
  dom.reviewSummary.innerHTML = '';
  dom.btnConfirmReview.disabled = true;
  reviewDecisions = {};
  isDiffVisible = false;
  diffCollapsedPaths.clear();
  dom.diffView.style.display = 'none';
  dom.btnToggleDiff.textContent = '👁️ Voir Diff';
}

// ── Card Builders ──

function createDeleteCard(id, del) {
  const card = document.createElement('div');
  card.className = 'review-card decided-approve';
  card.dataset.id = id;
  card.innerHTML = `
    <div class="review-card-header"><span class="review-type type-delete">🗑️ Suppression</span></div>
    <div class="r-title">${esc(del.title)}</div>
    <div class="r-url">${esc(del.url || '')}</div>
    <div class="r-reason">💬 ${esc(del.reason || 'Aucune raison spécifiée')}</div>
    <div class="review-actions">
      <button class="rbtn approve active" data-action="approve">✅ Supprimer</button>
      <button class="rbtn reject" data-action="reject">❌ Garder</button>
    </div>
  `;
  card.querySelectorAll('.rbtn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const action = btn.dataset.action;
      reviewDecisions[id] = action;
      card.querySelectorAll('.rbtn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      card.className = `review-card decided-${action}`;
      if (isDiffVisible) updateDiffView();
    });
  });
  return card;
}

function createDuplicateCard(id, dup) {
  const card = document.createElement('div');
  card.className = 'review-card';
  card.dataset.id = id;
  card.innerHTML = `
    <div class="review-card-header"><span class="review-type type-duplicate">📋 Doublon</span></div>
    <div class="r-reason">💬 ${esc(dup.reason || 'URLs identiques')}</div>
    <div class="review-items">
      <label>
        <input type="radio" name="${id}" value="keepA" checked>
        <div><strong>Garder :</strong> ${esc(dup.keep?.title || '?')} <small>(📁 ${esc(dup.keep?.folder || '?')})</small>
        <div class="dup-url">${esc(dup.keep?.url || '')}</div></div>
      </label>
      <label>
        <input type="radio" name="${id}" value="keepB">
        <div><strong>Garder plutôt :</strong> ${esc(dup.remove?.title || '?')} <small>(📁 ${esc(dup.remove?.folder || '?')})</small>
        <div class="dup-url">${esc(dup.remove?.url || '')}</div></div>
      </label>
      <label>
        <input type="radio" name="${id}" value="both">
        <div><strong>Garder les deux</strong></div>
      </label>
    </div>
  `;
  card.querySelectorAll('input[type="radio"]').forEach((radio) => {
    radio.addEventListener('change', () => {
      reviewDecisions[id] = radio.value;
      if (isDiffVisible) updateDiffView();
    });
  });
  return card;
}

function createMoveCard(id, mov) {
  const card = document.createElement('div');
  card.className = 'review-card decided-approve';
  card.dataset.id = id;
  card.innerHTML = `
    <div class="review-card-header"><span class="review-type type-move">📦 Déplacement</span></div>
    <div class="r-title">${esc(mov.title)}</div>
    <div class="r-url">${esc(mov.url || '')}</div>
    <div class="r-detail">📁 ${esc(mov.from || '?')} → 📁 ${esc(mov.to || '?')}</div>
    <div class="r-reason">💬 ${esc(mov.reason || 'Meilleur classement')}</div>
    <div class="review-actions">
      <button class="rbtn approve active" data-action="approve">✅ Déplacer</button>
      <button class="rbtn reject" data-action="reject">❌ Laisser</button>
    </div>
  `;
  card.querySelectorAll('.rbtn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const action = btn.dataset.action;
      reviewDecisions[id] = action;
      card.querySelectorAll('.rbtn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      card.className = `review-card decided-${action}`;
      if (isDiffVisible) updateDiffView();
    });
  });
  return card;
}

function esc(str) {
  const div = document.createElement('div');
  div.textContent = str;
  return div.innerHTML;
}

// ═══════════════════════════════════════════════════════════════
// Apply Review Decisions
// ═══════════════════════════════════════════════════════════════

function applyDecisions(parsed) {
  // Deep clone the proposed result
  const result = JSON.parse(JSON.stringify(parsed.result));
  const conserved = []; // Items to add to "📌 Conservés" folder

  // 1. Rejected deletions → re-add to conserved
  parsed.deletions.forEach((del, i) => {
    const decision = reviewDecisions[`del-${i}`];
    if (decision === 'reject') {
      conserved.push({ title: del.title, url: del.url });
    }
  });

  // 2. Duplicates
  parsed.duplicates.forEach((dup, i) => {
    const decision = reviewDecisions[`dup-${i}`];
    if (decision === 'both') {
      // AI removed dup.remove → add it back
      conserved.push({ title: dup.remove.title, url: dup.remove.url });
    } else if (decision === 'keepB') {
      // AI kept A, user wants B instead → replace A with B in tree, and add A to conserved
      const replaced = replaceInTree(result, dup.keep.url, {
        title: dup.remove.title,
        url: dup.remove.url,
      });
      if (!replaced) {
        // Couldn't find A in tree, just add B
        conserved.push({ title: dup.remove.title, url: dup.remove.url });
      }
    }
    // 'keepA' → no change needed
  });

  // 3. Rejected moves → remove from new location, add to conserved
  parsed.moves.forEach((mov, i) => {
    const decision = reviewDecisions[`mov-${i}`];
    if (decision === 'reject') {
      removeFromTree(result, mov.url);
      conserved.push({ title: mov.title, url: mov.url });
    }
  });

  // Add conserved items to result
  if (conserved.length > 0) {
    result.push({
      title: '📌 Conservés',
      children: conserved,
    });
  }

  return result;
}

function removeFromTree(items, url) {
  for (let i = items.length - 1; i >= 0; i--) {
    if (items[i].url === url) {
      items.splice(i, 1);
      return true;
    }
    if (items[i].children && removeFromTree(items[i].children, url)) {
      return true;
    }
  }
  return false;
}

function replaceInTree(items, oldUrl, newBookmark) {
  for (let i = 0; i < items.length; i++) {
    if (items[i].url === oldUrl) {
      items[i] = newBookmark;
      return true;
    }
    if (items[i].children && replaceInTree(items[i].children, oldUrl, newBookmark)) {
      return true;
    }
  }
  return false;
}

// ═══════════════════════════════════════════════════════════════
// Diff View Logic
// ═══════════════════════════════════════════════════════════════

function toggleDiff() {
  isDiffVisible = !isDiffVisible;
  dom.diffView.style.display = isDiffVisible ? 'flex' : 'none';
  dom.btnToggleDiff.textContent = isDiffVisible ? '👁️ Masquer Diff' : '👁️ Voir Diff';
  if (isDiffVisible) {
    updateDiffView();
  }
}

function buildUrlMap(items, currentPath = '') {
  let map = {};
  for (const item of items) {
    if (item.url) {
      map[item.url] = currentPath;
    } else if (item.children) {
      const folderPath = currentPath ? `${currentPath} > ${item.title}` : item.title;
      Object.assign(map, buildUrlMap(item.children, folderPath));
    }
  }
  return map;
}

function updateDiffView() {
  if (!isDiffVisible || !parsedResponse) return;
  const currentProposedTree = applyDecisions(parsedResponse);
  
  const mapBefore = buildUrlMap(originalBookmarks);
  const mapAfter = buildUrlMap(currentProposedTree);
  
  dom.diffLeft.innerHTML = '';
  renderDiffTree(originalBookmarks, dom.diffLeft, mapAfter, 'left');
  
  dom.diffRight.innerHTML = '';
  renderDiffTree(currentProposedTree, dom.diffRight, mapBefore, 'right');
}

function renderDiffTree(items, container, otherMap, side, currentPath = '', depth = 0) {
  for (const item of items) {
    if (item.url) {
      const node = document.createElement('div');
      node.className = `diff-node diff-item`;
      node.style.paddingLeft = `${depth * 12}px`;
      node.title = item.url;
      
      const otherPath = otherMap[item.url];
      
      if (otherPath === undefined) {
        if (side === 'left') {
          node.classList.add('diff-removed');
          node.innerHTML = `<span class="diff-icon">🗑️</span>${esc(item.title)}`;
        } else {
          node.classList.add('diff-added');
          node.innerHTML = `<span class="diff-icon">✨</span>${esc(item.title)}`;
        }
      } else if (otherPath !== currentPath) {
        node.classList.add('diff-moved');
        node.innerHTML = `<span class="diff-icon">📦</span>${esc(item.title)}`;
        node.title += `\n(Déplacé ${side === 'left' ? 'vers' : 'depuis'} : ${otherPath})`;
      } else {
        node.classList.add('diff-unchanged');
        node.innerHTML = `<span class="diff-icon">·</span>${esc(item.title)}`;
      }
      container.appendChild(node);
    } else if (item.children) {
      const folderPath = currentPath ? `${currentPath} > ${item.title}` : item.title;
      
      const node = document.createElement('div');
      node.className = `diff-node diff-folder`;
      node.style.paddingLeft = `${depth * 12}px`;
      node.innerHTML = `<span class="diff-folder-chevron">▼</span>📁 ${esc(item.title)}`;
      
      const childrenContainer = document.createElement('div');
      childrenContainer.className = 'diff-children';
      const stateKey = `${side}-${folderPath}`;
      const isCollapsed = diffCollapsedPaths.has(stateKey);
      if (isCollapsed) {
        node.classList.add('collapsed');
        childrenContainer.classList.add('collapsed');
      }
      
      node.addEventListener('click', () => {
        const currentlyCollapsed = node.classList.toggle('collapsed');
        childrenContainer.classList.toggle('collapsed');
        if (currentlyCollapsed) {
          diffCollapsedPaths.add(stateKey);
        } else {
          diffCollapsedPaths.delete(stateKey);
        }
      });

      container.appendChild(node);
      container.appendChild(childrenContainer);
      
      renderDiffTree(item.children, childrenContainer, otherMap, side, folderPath, depth + 1);
    }
  }
}

// ═══════════════════════════════════════════════════════════════
// Confirm Review & Import
// ═══════════════════════════════════════════════════════════════

async function handleConfirmReview() {
  if (!parsedResponse) {
    showStatus('Aucune réponse à traiter', 'error');
    return;
  }

  const finalTree = applyDecisions(parsedResponse);
  hideReview();
  await importBookmarks(finalTree);
}

async function handleImportResponse() {
  if (!parsedResponse) {
    showStatus('Aucune réponse JSON valide à importer', 'error');
    return;
  }
  processResponse(parsedResponse);
}

// ═══════════════════════════════════════════════════════════════
// Import to AIWorkflow
// ═══════════════════════════════════════════════════════════════

async function importBookmarks(bookmarkData) {
  try {
    showStatus('Création des favoris dans AIWorkflow…', 'info', true);
    const response = await chrome.runtime.sendMessage({
      action: 'importBookmarks',
      data: bookmarkData,
    });
    if (response.success) {
      showStatus(`✓ ${response.created} favori(s) créé(s) dans AIWorkflow`, 'success');
      addLogEntries(response.entries || []);
      dom.responseTextarea.value = '';
      handleResponseInput();
    } else {
      showStatus('Erreur import: ' + response.error, 'error');
    }
  } catch (err) {
    console.error('Import failed:', err);
    showStatus('Erreur: ' + err.message, 'error');
  }
}

// ═══════════════════════════════════════════════════════════════
// Log
// ═══════════════════════════════════════════════════════════════

function addLogEntries(entries) {
  const emptyState = dom.logArea.querySelector('.empty-state');
  if (emptyState) emptyState.remove();

  for (const entry of entries) {
    const div = document.createElement('div');
    div.className = 'log-entry';

    const icon = document.createElement('span');
    icon.className = 'icon';
    icon.textContent = entry.type === 'folder' ? '📁' : '🔗';

    const text = document.createElement('span');
    if (entry.url) {
      const link = document.createElement('a');
      link.href = entry.url;
      link.target = '_blank';
      link.textContent = entry.title;
      text.appendChild(link);
    } else {
      text.textContent = entry.title;
    }

    div.appendChild(icon);
    div.appendChild(text);
    dom.logArea.appendChild(div);
  }
  dom.logArea.scrollTop = dom.logArea.scrollHeight;
}

// ═══════════════════════════════════════════════════════════════
// Status Bar
// ═══════════════════════════════════════════════════════════════

function showStatus(message, type = 'info', showSpinner = false) {
  dom.statusBar.className = `status-bar visible ${type}`;
  dom.statusText.textContent = message;
  dom.statusSpinner.style.display = showSpinner ? 'block' : 'none';

  if (type !== 'info' || !showSpinner) {
    setTimeout(() => { dom.statusBar.classList.remove('visible'); }, 5000);
  }
}

// ═══════════════════════════════════════════════════════════════
// Event Bindings
// ═══════════════════════════════════════════════════════════════

function bindEvents() {
  // Settings
  dom.btnSaveKey.addEventListener('click', saveApiKey);
  dom.btnDeleteKey.addEventListener('click', deleteApiKey);
  dom.apiProvider.addEventListener('change', () => {
    currentProvider = dom.apiProvider.value;
    currentModel = null;
    populateModels(currentProvider);
  });
  dom.apiModel.addEventListener('change', () => { currentModel = dom.apiModel.value; });

  // Tree toolbar
  dom.btnSelectAll.addEventListener('click', selectAllFolders);
  dom.btnDeselectAll.addEventListener('click', deselectAllFolders);
  dom.btnExpandAll.addEventListener('click', expandAllFolders);
  dom.btnCollapseAll.addEventListener('click', collapseAllFolders);

  // Prompt Profiles
  dom.promptProfileSelect.addEventListener('change', async () => {
    const selectedName = dom.promptProfileSelect.value;
    dom.userPrompt.value = customProfiles[selectedName];
    await chrome.storage.local.set({ lastUsedProfile: selectedName });
  });
  dom.btnSaveProfile.addEventListener('click', saveProfile);
  dom.btnDeleteProfile.addEventListener('click', deleteProfile);

  // Workspace
  dom.btnCopyPayload.addEventListener('click', copyPayloadToClipboard);
  dom.btnExecuteApi.addEventListener('click', executeViaApi);

  // Response
  dom.responseTextarea.addEventListener('input', handleResponseInput);
  dom.responseTextarea.addEventListener('paste', () => {
    setTimeout(handleResponseInput, 50);
  });
  dom.btnImportResponse.addEventListener('click', handleImportResponse);

  // Review
  dom.btnConfirmReview.addEventListener('click', handleConfirmReview);
  dom.btnToggleDiff.addEventListener('click', toggleDiff);

  // API key field UX
  dom.apiKeyInput.addEventListener('focus', () => {
    if (dom.apiKeyInput.value === '••••••••••••••••') dom.apiKeyInput.value = '';
  });
  dom.apiKeyInput.addEventListener('blur', () => {
    if (!dom.apiKeyInput.value && currentApiKey) dom.apiKeyInput.value = '••••••••••••••••';
  });
}
