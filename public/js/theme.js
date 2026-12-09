/*
 * theme.js — temi predefiniti e personalizzati, salvati in localStorage.
 * Espone window.ThemeManager.init().
 */
(function (root) {
  'use strict';

  const THEME_VARIABLES = [
    { key: '--bg', label: 'Sfondo principale', defaultValue: '#050c1e' },
    { key: '--panel', label: 'Pannelli', defaultValue: '#111c3a' },
    { key: '--panel-2', label: 'Sfondo secondario', defaultValue: '#0f1a34' },
    { key: '--accent', label: 'Accento', defaultValue: '#38bdf8' },
    { key: '--text', label: 'Testo principale', defaultValue: '#f8fafc' },
    { key: '--muted', label: 'Testo secondario', defaultValue: '#b0c4ff' },
    { key: '--border', label: 'Bordi', defaultValue: '#24345a' },
    { key: '--danger', label: 'Avvisi', defaultValue: '#f43f5e' }
  ];
  const THEME_PRESETS = {
    aurora: {
      label: 'Aurora',
      values: {
        '--bg': '#050c1e',
        '--panel': '#111c3a',
        '--panel-2': '#0f1a34',
        '--accent': '#38bdf8',
        '--text': '#f8fafc',
        '--muted': '#b0c4ff',
        '--border': '#24345a',
        '--danger': '#f43f5e'
      }
    },
    dusk: {
      label: 'Tramonto',
      values: {
        '--bg': '#1a1035',
        '--panel': '#211347',
        '--panel-2': '#2c1a5a',
        '--accent': '#ff9f43',
        '--text': '#fdf2f8',
        '--muted': '#f5c8ff',
        '--border': '#412060',
        '--danger': '#f87171'
      }
    },
    forest: {
      label: 'Foresta',
      values: {
        '--bg': '#0b1c17',
        '--panel': '#142822',
        '--panel-2': '#1c3a31',
        '--accent': '#34d399',
        '--text': '#ecfdf5',
        '--muted': '#a7f3d0',
        '--border': '#1f4b3c',
        '--danger': '#f8b4b4'
      }
    },
    graphite: {
      label: 'Grafite',
      values: {
        '--bg': '#0b0d10',
        '--panel': '#14171c',
        '--panel-2': '#1c2128',
        '--accent': '#3b82f6',
        '--text': '#f3f4f6',
        '--muted': '#9ca3af',
        '--border': '#272b33',
        '--danger': '#f87272'
      }
    }
  };
  const STORAGE_KEYS = {
    activeTheme: 'imageLocalizator.theme.active',
    customThemes: 'imageLocalizator.theme.custom'
  };
  const state = {
    theme: { active: 'aurora', custom: {} },
    config: { storageAvailable: false }
  };
  const dom = {};

  function safeAddEventListener(element, eventName, handler) {
    if (element && typeof element.addEventListener === 'function') {
      element.addEventListener(eventName, handler);
    }
  }

  function init() {
    dom.themeButton = document.getElementById('themeButton');
    dom.themePanel = document.getElementById('themePanel');
    dom.themeClose = document.getElementById('themeClose');
    dom.themePresetList = document.getElementById('themePresetList');
    dom.customThemeList = document.getElementById('customThemeList');
    dom.customThemeForm = document.getElementById('customThemeForm');
    dom.customThemeFields = document.getElementById('customThemeFields');
    dom.customThemeName = document.getElementById('customThemeName');
    dom.clearCustomThemes = document.getElementById('clearCustomThemes');
    try {
      const testKey = '__image_localizator__';
      localStorage.setItem(testKey, '1');
      localStorage.removeItem(testKey);
      state.config.storageAvailable = true;
    } catch (error) {
      state.config.storageAvailable = false;
    }
    initializeThemeManager();
  }

  function initializeThemeManager() {
    if (!dom.themeButton || !dom.themePanel) {
      return;
    }
    buildCustomThemeFields();
    if (state.config.storageAvailable) {
      state.theme.custom = loadCustomThemes();
      const storedActive = localStorage.getItem(STORAGE_KEYS.activeTheme);
      if (storedActive && (THEME_PRESETS[storedActive] || state.theme.custom[storedActive])) {
        state.theme.active = storedActive;
      }
    }
    applyTheme(state.theme.active);
    renderThemeLists();
    safeAddEventListener(dom.themeButton, 'click', toggleThemePanel);
    safeAddEventListener(dom.themeClose, 'click', () => closeThemePanel(true));
    safeAddEventListener(dom.themePresetList, 'click', handleThemeChipClick);
    safeAddEventListener(dom.customThemeList, 'click', handleThemeChipClick);
    safeAddEventListener(dom.customThemeForm, 'submit', handleCustomThemeSubmit);
    safeAddEventListener(dom.clearCustomThemes, 'click', clearAllCustomThemes);
    document.addEventListener('click', handleThemeOutsideClick);
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        closeThemePanel();
      }
    });
  }

  function buildCustomThemeFields() {
    if (!dom.customThemeFields) {
      return;
    }
    dom.customThemeFields.innerHTML = '';
    THEME_VARIABLES.forEach(({ key, label, defaultValue }) => {
      const wrapper = document.createElement('div');
      wrapper.className = 'theme-color-picker';
      const inputId = `theme-color-${key.replace(/^-+/, '')}`;
      wrapper.innerHTML = `
        <label for="${inputId}">${label}</label>
        <input type="color" id="${inputId}" data-variable="${key}" value="${defaultValue}">
      `;
      dom.customThemeFields.appendChild(wrapper);
    });
    populateCustomThemeFields();
  }

  function populateCustomThemeFields(values) {
    if (!dom.customThemeFields) {
      return;
    }
    const themeValues = values || getThemeDefinition(state.theme.active)?.values || {};
    THEME_VARIABLES.forEach(({ key, defaultValue }) => {
      const input = dom.customThemeFields.querySelector(`[data-variable="${key}"]`);
      if (!input) {
        return;
      }
      const value = themeValues[key] || defaultValue || '#000000';
      input.value = normalizeColor(value, defaultValue || '#000000');
    });
  }

  function renderThemeLists() {
    if (!dom.themePresetList || !dom.customThemeList) {
      return;
    }
    dom.themePresetList.innerHTML = '';
    Object.entries(THEME_PRESETS).forEach(([name, definition]) => {
      dom.themePresetList.appendChild(createThemeChip(name, definition, false));
    });
    dom.customThemeList.innerHTML = '';
    const customEntries = Object.entries(state.theme.custom);
    customEntries.forEach(([name, definition]) => {
      dom.customThemeList.appendChild(createThemeChip(name, definition, true));
    });
    const isEmpty = customEntries.length === 0;
    dom.customThemeList.dataset.empty = isEmpty ? 'true' : 'false';
    if (dom.clearCustomThemes) {
      dom.clearCustomThemes.hidden = isEmpty;
    }
  }

  function createThemeChip(name, definition, isCustom) {
    const wrapper = document.createElement('div');
    wrapper.className = 'theme-chip';
    wrapper.dataset.theme = name;
    wrapper.dataset.active = state.theme.active === name ? 'true' : 'false';
    const selectButton = document.createElement('button');
    selectButton.type = 'button';
    selectButton.className = 'theme-chip__select';
    selectButton.dataset.themeSelect = name;
    selectButton.textContent = definition.label || name;
    wrapper.appendChild(selectButton);
    if (isCustom) {
      const deleteButton = document.createElement('button');
      deleteButton.type = 'button';
      deleteButton.className = 'theme-chip__delete';
      deleteButton.dataset.themeDelete = name;
      deleteButton.setAttribute('aria-label', `Elimina il tema ${definition.label || name}`);
      deleteButton.textContent = '×';
      wrapper.appendChild(deleteButton);
    }
    return wrapper;
  }

  function handleThemeChipClick(event) {
    const deleteBtn = event.target.closest('[data-theme-delete]');
    if (deleteBtn) {
      const themeName = deleteBtn.dataset.themeDelete;
      delete state.theme.custom[themeName];
      saveCustomThemes();
      if (state.theme.active === themeName) {
        applyTheme('aurora');
      } else {
        renderThemeLists();
      }
      return;
    }
    const selectBtn = event.target.closest('[data-theme-select]');
    if (selectBtn) {
      applyTheme(selectBtn.dataset.themeSelect);
      closeThemePanel();
    }
  }

  function handleCustomThemeSubmit(event) {
    event.preventDefault();
    if (!dom.customThemeName) {
      return;
    }
    const label = dom.customThemeName.value.trim();
    if (!label) {
      dom.customThemeName.focus();
      return;
    }
    const themeValues = {};
    THEME_VARIABLES.forEach(({ key, defaultValue }) => {
      const input = dom.customThemeFields.querySelector(`[data-variable="${key}"]`);
      themeValues[key] = (input?.value || defaultValue).trim();
    });
    const themeId = generateThemeId(label);
    state.theme.custom[themeId] = { label, values: themeValues };
    saveCustomThemes();
    dom.customThemeForm.reset();
    populateCustomThemeFields(themeValues);
    renderThemeLists();
    applyTheme(themeId);
  }

  function clearAllCustomThemes() {
    if (!Object.keys(state.theme.custom).length) {
      return;
    }
    if (!confirm('Vuoi eliminare tutti i temi personalizzati?')) {
      return;
    }
    state.theme.custom = {};
    saveCustomThemes();
    if (!THEME_PRESETS[state.theme.active]) {
      // il tema attivo era uno di quelli appena eliminati
      applyTheme('aurora');
    } else {
      renderThemeLists();
    }
  }

  function toggleThemePanel() {
    setThemePanelVisibility(dom.themePanel?.hidden);
  }

  function closeThemePanel(focusButton = false) {
    setThemePanelVisibility(false, focusButton);
  }

  function setThemePanelVisibility(isVisible, focusButton = false) {
    if (!dom.themePanel || !dom.themeButton) {
      return;
    }
    if (isVisible) {
      dom.themePanel.hidden = false;
      dom.themePanel.classList.add('theme-panel--open');
      dom.themeButton.setAttribute('aria-expanded', 'true');
      populateCustomThemeFields();
    } else {
      dom.themePanel.hidden = true;
      dom.themePanel.classList.remove('theme-panel--open');
      dom.themeButton.setAttribute('aria-expanded', 'false');
      if (focusButton) {
        dom.themeButton.focus();
      }
    }
  }

  function handleThemeOutsideClick(event) {
    if (!dom.themePanel || dom.themePanel.hidden) {
      return;
    }
    const insidePanel = dom.themePanel.contains(event.target);
    const onButton = dom.themeButton?.contains(event.target);
    if (!insidePanel && !onButton) {
      closeThemePanel();
    }
  }

  function applyTheme(themeName) {
    const definition = getThemeDefinition(themeName);
    if (!definition) {
      return;
    }
    Object.entries(definition.values).forEach(([variable, value]) => {
      document.documentElement.style.setProperty(variable, value);
    });
    state.theme.active = themeName;
    if (state.config.storageAvailable) {
      localStorage.setItem(STORAGE_KEYS.activeTheme, themeName);
    }
    renderThemeLists();
    populateCustomThemeFields(definition.values);
  }

  function getThemeDefinition(name) {
    return THEME_PRESETS[name] || state.theme.custom[name] || null;
  }

  function saveCustomThemes() {
    if (!state.config.storageAvailable) {
      return;
    }
    localStorage.setItem(STORAGE_KEYS.customThemes, JSON.stringify(state.theme.custom));
  }

  function loadCustomThemes() {
    if (!state.config.storageAvailable) {
      return {};
    }
    try {
      const stored = localStorage.getItem(STORAGE_KEYS.customThemes);
      return stored ? JSON.parse(stored) : {};
    } catch (error) {
      return {};
    }
  }

  function normalizeColor(value, fallback) {
    const trimmed = (value || '').trim();
    if (trimmed.startsWith('#') && (trimmed.length === 7 || trimmed.length === 4)) {
      return trimmed.length === 4
        ? `#${trimmed[1]}${trimmed[1]}${trimmed[2]}${trimmed[2]}${trimmed[3]}${trimmed[3]}`
        : trimmed;
    }
    return fallback || '#000000';
  }

  function generateThemeId(label) {
    const base = label
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'tema';
    let candidate = base;
    let counter = 1;
    while (THEME_PRESETS[candidate] || state.theme.custom[candidate]) {
      candidate = `${base}-${counter++}`;
    }
    return candidate;
  }

  root.ThemeManager = { init };
})(window);
