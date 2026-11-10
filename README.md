# ⭐ AI Bookmark Assistant (GestFav)

> **Extension de navigateur Chrome (Manifest V3)** d'organisation et de tri intelligent des favoris propulsée par l'intelligence artificielle (Google Gemini & OpenAI GPT), avec mode alternatif sans clé API par presse-papier.

---

## 🎯 Fonctionnalités Clés

- 🧠 **Organisation Automatisée par IA** :
  - Analyse des titres et URLs des favoris non triés.
  - Regroupement thématique automatique dans une arborescence claire et hiérarchisée.
- 🛡️ **Sécurité Non-Destructive (Dossier AIWorkflow)** :
  - L'extension n'altère ni ne supprime jamais l'arborescence existante de vos favoris.
  - Toutes les créations et réorganisations s'effectuent exclusivement au sein d'un dossier dédié isolé nommé `AIWorkflow`.
- 🔌 **Double Mode de Fonctionnement** :
  1. **Mode API Direct** : saisie d'une clé API Google Gemini ou OpenAI dans les options pour un traitement 100% autonome en tâche de fond.
  2. **Mode Presse-Papier (Zero-API)** : exporte un prompt formaté de vos favoris dans le presse-papier pour l'envoyer manuellement à ChatGPT, Claude ou DeepSeek, puis colle le JSON résultant pour l'appliquer en un clic.
- ⚡ **Compatibilité Manifest V3** :
  - Service worker en arrière-plan (`background.js`).
  - Permissions granulaires (`bookmarks`, `storage`, `clipboardRead`, `clipboardWrite`).

---

## 🏗️ Structure du Projet

```
GestFav/
├── manifest.json              # Déclaration Manifest V3 de l'extension Chrome
├── popup.html                 # Interface utilisateur de l'extension (moderne et sombre)
├── popup.js                   # Contrôleur d'interface, gestion des clés API et actions
├── background.js              # Service Worker (manipulation de l'API chrome.bookmarks)
├── icons/                     # Icônes de l'extension (16x16, 48x48, 128x128)
└── README.md                  # Documentation technique
```

---

## 🛠️ Stack Technique

- **Plateforme** : Google Chrome / Chromium (Brave, Edge, Opera)
- **Format** : WebExtensions Manifest V3
- **APIs Navigateur** : `chrome.bookmarks`, `chrome.storage.local`, `chrome.runtime`
- **Langages** : HTML5, CSS3, JavaScript ES2022 natif (sans bundler lourd)

---

## 🚀 Installation & Utilisation

### 1. Charger l'extension dans le navigateur
1. Ouvrez Google Chrome et accédez à :
   ```text
   chrome://extensions/
   ```
2. Activez le curseur **Mode développeur** en haut à droite.
3. Cliquez sur le bouton **Charger l'extension non empaquetée**.
4. Sélectionnez le dossier `e:\Reste\PROJET_PERSO\GestFav`.
5. L'icône de l'extension apparaît dans la barre d'outils Chrome.

### 2. Configuration & Utilisation
- Cliquez sur l'icône de l'extension pour ouvrir la popup.
- Dans l'onglet **Paramètres**, sélectionnez votre fournisseur (Gemini ou OpenAI) et enregistrez votre clé API.
- Cliquez sur **Analyser mes favoris** pour lancer le tri automatique.

---

## 🔍 Validation & Tests Effectués

| Test | Résultat | Notes |
|---|---|---|
| Syntaxe JS (`node --check`) | ✅ Validé | `background.js` et `popup.js` conformes ES2022 |
| Validation Manifest V3 | ✅ Validé | Schéma `manifest.json` avec Service Worker conforme |
| Endpoints déclarés | ✅ Validé | Host permissions `generativelanguage.googleapis.com` et `api.openai.com` |

---

## 🤖 Guide de Reprise pour une IA

Si vous devez faire évoluer cette extension :
1. **Intégration d'Anthropic Claude API** :
   - Ajouter `https://api.anthropic.com/*` dans les `host_permissions` du `manifest.json`.
   - Ajouter l'appel à l'API Messages de Claude dans `popup.js`.
2. **Détection des Doublons en Amont** :
   - Ajouter un onglet "Nettoyage rapide" détectant les URLs identiques ou canoniques (`http` vs `https`, paramètres de tracking UTM) avant d'envoyer la liste à l'IA pour économiser des tokens.
3. **Barre de Progression par Lots (Chunking)** :
   - Pour les collections de plus de 1 000 favoris, découper l'envoi en lots de 150 favoris avec barre de progression pour ne pas dépasser la fenêtre de contexte ni le timeout des requêtes.
