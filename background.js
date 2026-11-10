/**
 * background.js — AI Bookmark Assistant Service Worker
 * Handles direct API calls (OpenAI / Gemini), JSON response parsing,
 * AIWorkflow folder management, and safe bookmark creation.
 */

'use strict';

// ═══════════════════════════════════════════════════════════════
// Constants
// ═══════════════════════════════════════════════════════════════

const AIWORKFLOW_FOLDER_NAME = 'AIWorkflow';
const BOOKMARKS_BAR_ID = '1'; // Chrome's Bookmarks Bar folder ID

// API Endpoints
const API_ENDPOINTS = {
  openai: 'https://api.openai.com/v1/chat/completions',
  gemini: (model) =>
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
};

// ═══════════════════════════════════════════════════════════════
// Message Listener
// ═══════════════════════════════════════════════════════════════

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  switch (message.action) {
    case 'callApi':
      handleCallApi(message.payload)
        .then(sendResponse)
        .catch((err) => sendResponse({ success: false, error: err.message }));
      return true; // Keep channel open for async

    case 'importBookmarks':
      handleImportBookmarks(message.data)
        .then(sendResponse)
        .catch((err) => sendResponse({ success: false, error: err.message }));
      return true;

    case 'getBookmarkTree':
      chrome.bookmarks
        .getTree()
        .then((tree) => sendResponse({ success: true, tree }))
        .catch((err) => sendResponse({ success: false, error: err.message }));
      return true;

    default:
      sendResponse({ success: false, error: `Unknown action: ${message.action}` });
      return false;
  }
});

// ═══════════════════════════════════════════════════════════════
// API Call Handler
// ═══════════════════════════════════════════════════════════════

async function handleCallApi(payload) {
  const settings = await chrome.storage.local.get(['apiKey', 'apiProvider', 'apiModel']);
  const { apiKey, apiProvider, apiModel } = settings;

  if (!apiKey) {
    return { success: false, error: 'Aucune clé API configurée' };
  }

  const provider = apiProvider || 'gemini';
  const model = apiModel || (provider === 'gemini' ? 'gemini-2.0-flash' : 'gpt-4o-mini');

  try {
    let responseText;
    if (provider === 'openai') {
      responseText = await callOpenAI(apiKey, model, payload);
    } else {
      responseText = await callGemini(apiKey, model, payload);
    }

    return { success: true, data: responseText };
  } catch (err) {
    console.error(`API call failed (${provider}):`, err);
    return { success: false, error: err.message };
  }
}

// ═══════════════════════════════════════════════════════════════
// OpenAI API
// ═══════════════════════════════════════════════════════════════

async function callOpenAI(apiKey, model, payload) {
  const response = await fetch(API_ENDPOINTS.openai, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      messages: [
        {
          role: 'system',
          content:
            'Respond only with valid JSON arrays. No explanations, no markdown.',
        },
        { role: 'user', content: payload },
      ],
      temperature: 0.3,
      max_tokens: 16384,
    }),
  });

  if (!response.ok) {
    const errBody = await response.text();
    throw new Error(
      `OpenAI API ${response.status}: ${truncate(errBody, 200)}`
    );
  }

  const data = await response.json();
  if (!data.choices || !data.choices[0]?.message?.content) {
    throw new Error('Réponse OpenAI inattendue (aucun contenu)');
  }

  return data.choices[0].message.content;
}

// ═══════════════════════════════════════════════════════════════
// Gemini API
// ═══════════════════════════════════════════════════════════════

async function callGemini(apiKey, model, payload) {
  const url = `${API_ENDPOINTS.gemini(model)}?key=${apiKey}`;

  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [
        {
          parts: [{ text: payload }],
        },
      ],
      generationConfig: {
        temperature: 0.3,
        maxOutputTokens: 16384,
        responseMimeType: 'application/json',
      },
    }),
  });

  if (!response.ok) {
    const errBody = await response.text();
    throw new Error(
      `Gemini API ${response.status}: ${truncate(errBody, 200)}`
    );
  }

  const data = await response.json();
  if (
    !data.candidates ||
    !data.candidates[0]?.content?.parts?.[0]?.text
  ) {
    throw new Error('Réponse Gemini inattendue (aucun contenu)');
  }

  return data.candidates[0].content.parts[0].text;
}

// ═══════════════════════════════════════════════════════════════
// Import Bookmarks Handler
// ═══════════════════════════════════════════════════════════════

async function handleImportBookmarks(bookmarkData) {
  // Validate the incoming data
  if (!Array.isArray(bookmarkData)) {
    return { success: false, error: 'Les données doivent être un tableau JSON' };
  }

  if (!validateBookmarkData(bookmarkData)) {
    return {
      success: false,
      error:
        'Structure JSON invalide. Chaque élément doit avoir "title" et optionnellement "url" ou "children". Les champs metadata Chrome sont interdits.',
    };
  }

  // Ensure AIWorkflow folder exists
  const folderId = await ensureAIWorkflowFolder();

  // Create bookmarks recursively
  const entries = [];
  await createBookmarksRecursive(folderId, bookmarkData, entries);

  return {
    success: true,
    created: entries.length,
    entries,
  };
}

// ═══════════════════════════════════════════════════════════════
// AIWorkflow Folder Management
// ═══════════════════════════════════════════════════════════════

async function ensureAIWorkflowFolder() {
  // Search for existing AIWorkflow folder in the Bookmarks Bar
  const results = await chrome.bookmarks.search({ title: AIWORKFLOW_FOLDER_NAME });

  for (const node of results) {
    // Must be a folder (no url) and be a direct child of the Bookmarks Bar
    if (!node.url && node.parentId === BOOKMARKS_BAR_ID) {
      return node.id;
    }
  }

  // If not in Bookmarks Bar, check "Other Bookmarks" (id: '2')
  for (const node of results) {
    if (!node.url && node.parentId === '2') {
      return node.id;
    }
  }

  // Create the folder in Bookmarks Bar
  const folder = await chrome.bookmarks.create({
    parentId: BOOKMARKS_BAR_ID,
    title: AIWORKFLOW_FOLDER_NAME,
  });

  return folder.id;
}

/**
 * Verifies that a given node ID is the AIWorkflow folder or a descendant of it.
 */
async function isDescendantOfAIWorkflow(nodeId) {
  const aiWorkflowId = await ensureAIWorkflowFolder();
  if (nodeId === aiWorkflowId) return true;

  let current = nodeId;
  const maxDepth = 50; // Safety limit
  for (let i = 0; i < maxDepth; i++) {
    try {
      const nodes = await chrome.bookmarks.get(current);
      if (!nodes || nodes.length === 0) return false;
      const node = nodes[0];
      if (node.parentId === aiWorkflowId) return true;
      if (!node.parentId || node.parentId === '0') return false;
      current = node.parentId;
    } catch {
      return false;
    }
  }
  return false;
}

// ═══════════════════════════════════════════════════════════════
// Recursive Bookmark Creation
// ═══════════════════════════════════════════════════════════════

async function createBookmarksRecursive(parentId, items, entries) {
  // Safety: verify parentId is within AIWorkflow
  const safe = await isDescendantOfAIWorkflow(parentId);
  if (!safe) {
    throw new Error(
      `SÉCURITÉ: Tentative d'écriture hors du dossier AIWorkflow (parentId: ${parentId})`
    );
  }

  for (const item of items) {
    if (item.children && Array.isArray(item.children)) {
      // Create a folder
      const folder = await chrome.bookmarks.create({
        parentId,
        title: item.title || 'Sans titre',
      });
      entries.push({ type: 'folder', title: folder.title });

      // Recurse into children
      await createBookmarksRecursive(folder.id, item.children, entries);
    } else if (item.url) {
      // Create a bookmark
      const bookmark = await chrome.bookmarks.create({
        parentId,
        title: item.title || 'Sans titre',
        url: item.url,
      });
      entries.push({
        type: 'bookmark',
        title: bookmark.title,
        url: bookmark.url,
      });
    }
    // Silently skip items with neither url nor children
  }
}

// ═══════════════════════════════════════════════════════════════
// Validation
// ═══════════════════════════════════════════════════════════════

function validateBookmarkData(items) {
  if (!Array.isArray(items)) return false;

  const forbidden = [
    'dateAdded',
    'id',
    'parentId',
    'index',
    'dateGroupModified',
    'dateLastUsed',
  ];

  for (const item of items) {
    if (typeof item !== 'object' || item === null) return false;
    if (typeof item.title !== 'string') return false;

    // Check for forbidden metadata fields
    for (const key of forbidden) {
      if (key in item) return false;
    }

    // Validate url if present
    if (item.url !== undefined && typeof item.url !== 'string') return false;

    // Validate children if present
    if (item.children !== undefined) {
      if (!Array.isArray(item.children)) return false;
      if (!validateBookmarkData(item.children)) return false;
    }

    // Must have either url or children (or both is technically okay)
    if (item.url === undefined && item.children === undefined) return false;
  }

  return true;
}

// ═══════════════════════════════════════════════════════════════
// Utilities
// ═══════════════════════════════════════════════════════════════

function truncate(str, maxLen) {
  if (!str) return '';
  return str.length > maxLen ? str.substring(0, maxLen) + '…' : str;
}
