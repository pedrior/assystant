(() => {
  "use strict";

  const URA_PREFIX_ID = "uraPrefix";
  const DDD_083_ID = "ddd083";
  const DDD_OTHERS_ID = "dddOthers";
  const URA_DELAY_ID = "uraDelaySec";
  const DTMF_SPEED_ID = "dtmfSpeedMs";
  const SAVE_BUTTON_ID = "saveButton";

  const STORAGE_SETTINGS_KEY = "settings";

  /**
   * Carrega as configurações do armazenamento local do Chrome.
   *
   * @async
   * @function loadSettings
   * @returns {Promise<Object>} Uma promise que resolve para o objeto de configurações armazenado no armazenamento
   *                            local do Chrome, ou um objeto vazio se nenhuma configuração for encontrada ou
   *                            ocorrer um erro.
   */
  async function loadSettings() {
    try {
      const result = await chrome.storage.local.get(STORAGE_SETTINGS_KEY);
      return result[STORAGE_SETTINGS_KEY] || {};
    } catch {
      return {};
    }
  }

  /**
   * Salva as configurações no armazenamento local do Chrome.
   *
   * @async
   * @param {Object} settings - O objeto de configurações a ser salvo.
   * @returns {Promise<void>}
   */
  async function saveSettings(settings) {
    try {
      await chrome.storage.local.set({ [STORAGE_SETTINGS_KEY]: settings });
    } catch (error) {
      console.error("[Assystant] Erro ao salvar configurações:", error);
      alert(`Ocorreu um erro ao salvar as configurações\n: ${error.message}`);
    }
  }

  /**
   * Obtém todos os elementos de entrada especificados por seus IDs e os retorna em um objeto.
   *
   * Esta função coleta elementos de entrada específicos do DOM com base em constantes de ID predefinidas:
   * - URA_PREFIX_ID
   * - DDD_083_ID
   * - DDD_OTHERS_ID
   * - URA_DELAY_ID
   * - DTMF_SPEED_ID
   *
   * Cada elemento deve existir no DOM, caso contrário um erro com uma mensagem descritiva é lançado.
   * @returns {Object.<string, HTMLElement>} Um objeto mapeando IDs de campos para seus elementos DOM correspondentes
   * @throws {Error} Lança um erro se algum dos elementos necessários não for encontrado no DOM
   */
  function getAllInputElements() {
    const inputs = {};
    const fields = [
      URA_PREFIX_ID,
      DDD_083_ID,
      DDD_OTHERS_ID,
      URA_DELAY_ID,
      DTMF_SPEED_ID,
    ];

    fields.forEach((id) => {
      const element = document.getElementById(id);
      if (!element) {
        throw new Error(
          `[Assystant] Elemento de ID "${id}" não encontrado no DOM.`
        );
      }

      inputs[id] = element;
    });

    return inputs;
  }

  /**
   * Valida e restringe um valor de entrada com base no tipo e restrições do elemento de entrada.
   *
   * @param {HTMLInputElement} input - O elemento de entrada contendo restrições de validação (type, min, max).
   * @param {string|number} value - O valor a ser validado.
   * @returns {string|number} Para entradas que não são do tipo número, retorna o valor original.
   * Para entradas numéricas, retorna o número validado restrito entre os valores mínimo e máximo.
   * Retorna o valor mínimo (ou 0) se o valor não puder ser analisado como um número.
   */
  function validateInputValue(input, value) {
    if (input.type !== "number") {
      return value;
    }

    const parsed = parseFloat(value);
    if (isNaN(parsed)) {
      return parseFloat(input.min) || 0;
    }

    const min = parseFloat(input.min);
    const max = parseFloat(input.max);

    let validated = parsed;

    if (!isNaN(min) && validated < min) validated = min;
    if (!isNaN(max) && validated > max) validated = max;

    return validated;
  }

  /**
   * Coleta e valida valores de entrada de uma coleção de elementos de entrada.
   *
   * @param {Object.<string, HTMLInputElement>} inputs - Um objeto contendo elementos de entrada, onde as chaves
   * são nomes de configurações e os valores são elementos de entrada.
   * @returns {Object.<string, *>} Um objeto contendo as configurações validadas, onde as chaves correspondem às
   * chaves do objeto de entrada e os valores são os valores de entrada validados.
   */
  function collectInputValues(inputs) {
    const settings = {};

    Object.entries(inputs).forEach(([key, input]) => {
      settings[key] = validateInputValue(input, input.value);
    });

    return settings;
  }

  function populateInputs(inputs, settings) {
    Object.entries(inputs).forEach(([key, input]) => {
      if (settings[key] !== undefined && settings[key] !== null) {
        input.value = settings[key];
      }
    });
  }

  /**
   * Manipula o evento de clique do botão de salvar, coletando valores de entrada, salvando configurações e
   * fechando a janela popup.
   * @async
   * @param {HTMLElement[]|NodeList} inputs - Coleção de elementos de entrada cujos valores serão coletados e salvos
   * @returns {Promise<void>} Uma promise que resolve quando as configurações são salvas e a janela é fechada.
   */
  async function handleSaveButtonClick(inputs) {
    const newSettings = collectInputValues(inputs);
    await saveSettings(newSettings);

    window.close(); // Fecha o popup
  }

  /**
   * Inicializa o popup carregando as configurações salvas e populando os campos de entrada.
   * Configura o listener do botão de salvar.
   * @async
   */
  async function initializePopup() {
    const inputs = getAllInputElements();
    const settings = await loadSettings();

    populateInputs(inputs, settings);

    // Configura o listener do botão de salvar
    document
      .getElementById(SAVE_BUTTON_ID)
      .addEventListener("click", () => handleSaveButtonClick(inputs));
  }

  // Inicializa o popup quando o DOM estiver completamente carregado.
  document.addEventListener("DOMContentLoaded", initializePopup);
})();
