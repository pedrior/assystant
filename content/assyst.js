(() => {
  "use strict";

  const SELECTORS = {
    ACTION_BAR: "#tbEventMain .nearsideFloat",
    INSTANT_BUTTON_ID: "assystant-instant-btn",
    POPUP_ID: "assystant-instant-popup",
    STYLES_ID: "assystant-styles",
    FIELD_AFFECTED_USER: "input[id$='affectedUserTelephone']",
    FIELD_CUSTOM_DDD: "input[id*='webCustomPropertyValue']",
    FIELD_REMARKS: "input[name='formattedRemarks']",
  };

  const REGEX_PHONE_BROAD =
    /(?:(?:\+55\s?)?\(?(?:[1-9][1-9])\)?\s?)?(?:(?:9\s?\d{4}[-.\s]?\d{4})|(?:\d{4}[-.\s]?\d{4}))\b/g;

  const ICON_INSTANT = `url('data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" height="16" width="16" viewBox="0 0 24 24" fill="%234CAF50"><path d="M20.01 15.38c-1.23 0-2.42-.2-3.53-.56a.977.977 0 00-1.01.24l-2.2 2.2a15.057 15.057 0 01-6.59-6.59l2.2-2.21c.28-.26.36-.65.25-1.01A11.36 11.36 0 018.5 4c0-.55-.45-1-1-1H4c-.55 0-1 .45-1 1 0 9.39 7.61 17 17 17 .55 0 1-.45 1-1v-3.5c0-.55-.45-1-1-1z"/></svg>')`;

  const PHONE = {
    DEFAULT_DDD: "83",
    BRAZIL_COUNTRY_CODE: "55",
    MOBILE_PREFIX: "9",
    LONG_DISTANCE_PREFIX: "0",
    MIN_LOCAL_LENGTH: 8,
    MAX_LOCAL_LENGTH: 9,
    MIN_FULL_LENGTH: 10,
    MAX_FULL_LENGTH: 11,
    DDD_LENGTH: 2,
    MOBILE_FIRST_DIGITS: /^[7-9]/,
  };

  const MESSAGE_ACTIONS = {
    DIAL_NUMBER: "DIAL_NUMBER",
    CANCEL_CALL: "CANCEL_CALL",
    GET_CALL_STATE: "GET_CALL_STATE",
  };

  const MESSAGE_RESPONSES = {
    INSTANT_TAB_NOT_FOUND: "INSTANT_TAB_NOT_FOUND",
    FAILED_TO_FORWARD_DIAL_TO_INSTANT: "FAILED_TO_FORWARD_DIAL_TO_INSTANT",
  };

  const CALL_COOLDOWN_MS = 4000; // 4 segundos de espera após o término da chamada

  let isPopupOpen = false;
  let queuedCallOption = null;
  let cooldownTimerId = null;

  /**
   * Carrega as configurações do armazenamento local do Chrome.
   * @async
   * @function loadSettings
   * @returns {Promise<Object>} As configurações carregadas ou um objeto vazio
   * caso as configurações não existam ou ocorra um erro.
   */
  async function loadSettings() {
    try {
      const result = await chrome.storage.local.get("settings");
      return result.settings || {};
    } catch (error) {
      console.error("Erro ao carregar configurações:", error);
      return {};
    }
  }

  /**
   * Remove caracteres não numéricos do texto de entrada, exceto o sinal de +.
   * @param {string} text - O texto contendo o número de telefone a ser limpo.
   * @returns {string} O número de telefone limpo contendo apenas dígitos.
   */
  function sanitizePhoneInput(text) {
    const trimmed = text.trim().replace(/[^\d+]/g, "");
    return trimmed.startsWith("+") ? trimmed.substring(1) : trimmed;
  }

  /**
   * Remove o código de país brasileiro (55) do número, se presente e válido.
   * @param {string} cleanNumber - O número de telefone limpo.
   * @returns {string} O número sem o código de país, ou o número original se o código não for válido.
   */
  function removeCountryCode(cleanNumber) {
    if (cleanNumber.startsWith(PHONE.BRAZIL_COUNTRY_CODE)) {
      const withoutCode = cleanNumber.substring(
        PHONE.BRAZIL_COUNTRY_CODE.length
      );

      const isValidBrazilianNumber =
        withoutCode.length === PHONE.MIN_FULL_LENGTH ||
        withoutCode.length === PHONE.MAX_FULL_LENGTH;

      if (isValidBrazilianNumber) {
        return withoutCode;
      }
    }

    return cleanNumber;
  }

  /**
   * Remove o prefixo de longa distância (0) do início do número, se presente.
   * @param {string} number - O número de telefone.
   * @returns {string} O número sem o prefixo de longa distância.
   */
  function removeLongDistancePrefix(number) {
    return number.startsWith(PHONE.LONG_DISTANCE_PREFIX)
      ? number.substring(1)
      : number;
  }

  /**
   * Extrai os componentes DDD e número local de um número de telefone limpo.
   * @param {string} cleanNumber - O número de telefone limpo.
   * @returns {Object|null} Um objeto contendo `ddd` e `number`, ou null se o formato for inválido.
   */
  function extractPhoneComponents(cleanNumber) {
    // Número completo com DDD
    if (
      cleanNumber.length === PHONE.MIN_FULL_LENGTH ||
      cleanNumber.length === PHONE.MAX_FULL_LENGTH
    ) {
      return {
        ddd: cleanNumber.substring(0, PHONE.DDD_LENGTH),
        number: cleanNumber.substring(PHONE.DDD_LENGTH),
      };
    }

    // Número local sem DDD
    if (
      cleanNumber.length === PHONE.MIN_LOCAL_LENGTH ||
      cleanNumber.length === PHONE.MAX_LOCAL_LENGTH
    ) {
      return {
        ddd: PHONE.DEFAULT_DDD,
        number: cleanNumber,
      };
    }

    return null;
  }

  /**
   * Adiciona o dígito 9 no início do número se for um celular de 8 dígitos.
   * @param {string} number - O número local de telefone.
   * @returns {string} O número com o dígito 9 adicionado, se necessário.
   * @remarks Verifica se o número tem 8 dígitos e começa com 7, 8 ou 9.
   */
  function addMobileDigitIfNeeded(number) {
    if (
      number.length === PHONE.MIN_LOCAL_LENGTH &&
      PHONE.MOBILE_FIRST_DIGITS.test(number)
    ) {
      return PHONE.MOBILE_PREFIX + number;
    }

    return number;
  }

  /**
   * Analisa e normaliza um número de telefone em formato brasileiro.
   * @param {string} rawText - O texto bruto contendo o número de telefone.
   * @returns {Object|null} Um objeto contendo `ddd` e `number` normalizados, ou null se inválido.
   * @remarks Aplica todas as etapas de sanitização, remoção de códigos e normalização.
   */
  function parsePhoneNumber(rawText) {
    if (!rawText || typeof rawText !== "string") {
      return null;
    }

    try {
      let processed = sanitizePhoneInput(rawText);

      processed = removeCountryCode(processed);
      processed = removeLongDistancePrefix(processed);

      const components = extractPhoneComponents(processed);
      if (!components) {
        return null;
      }

      components.number = addMobileDigitIfNeeded(components.number);

      if (!components.ddd || !components.number) {
        return null;
      }

      return components;
    } catch (error) {
      console.error("Erro ao analisar número de telefone:", error);
      return null;
    }
  }

  /**
   * Formata um número de telefone no padrão brasileiro (XX) XXXXX-XXXX ou (XX) XXXX-XXXX.
   * @param {string} ddd - O código de área (DDD).
   * @param {string} number - O número local.
   * @returns {string} O número formatado no padrão brasileiro.
   */
  function formatPhoneNumber(ddd, number) {
    const splitPoint = number.length === PHONE.MAX_LOCAL_LENGTH ? 5 : 4;
    const part1 = number.substring(0, splitPoint);
    const part2 = number.substring(splitPoint);

    return `(${ddd}) ${part1}-${part2}`;
  }

  /**
   * Extrai o valor de um campo de telefone do DOM usando um seletor CSS.
   * @param {string} selector - O seletor CSS do campo.
   * @param {boolean} [useLast=false] - Se true, usa o último elemento correspondente ao invés do primeiro.
   * @returns {string|null} O valor do campo ou null se não encontrado.
   */
  function extractPhoneFromField(selector, useLast = false) {
    const elements = document.querySelectorAll(selector);

    if (elements.length === 0) {
      return null;
    }

    const element = useLast ? elements[elements.length - 1] : elements[0];
    return element?.value || null;
  }

  /**
   * Extrai e analisa números de telefone de campos específicos do DOM da aplicação Assyst.
   * @returns {Map<string, Object>} Um Map com números únicos, onde a chave é DDD+número e o valor
   * contém os componentes `ddd` e `number`.
   * @remarks Busca em três fontes: campo de usuário afetado, campos customizados e descrição.
   */
  function scrapePhoneNumbersFromDOM() {
    const uniquePhones = new Map();

    const addIfValid = (text) => {
      if (!text) {
        return;
      }

      const parsed = parsePhoneNumber(text);

      if (parsed) {
        const uniqueKey = parsed.ddd + parsed.number;
        uniquePhones.set(uniqueKey, parsed);
      }
    };

    // 1. Campo "Usuário Afetado"
    const affectedUser = extractPhoneFromField(SELECTORS.FIELD_AFFECTED_USER);
    if (affectedUser) {
      addIfValid(affectedUser);
    }

    // 2. Campos de propriedade customizada
    const customField = extractPhoneFromField(SELECTORS.FIELD_CUSTOM_DDD, true);
    if (customField) {
      addIfValid(customField);
    }

    // 3. Campo de descrição
    const remarks = extractPhoneFromField(SELECTORS.FIELD_REMARKS);
    if (remarks) {
      const matches = remarks.match(REGEX_PHONE_BROAD) || [];
      matches.forEach(addIfValid);
    }

    return uniquePhones;
  }

  /**
   * Cria uma opção de discagem via URA (Unidade de Resposta Audível).
   * @param {Object} settings - As configurações da extensão.
   * @param {string} ddd - O código de área (DDD).
   * @param {string} number - O número local.
   * @param {string} display - O número formatado para exibição.
   * @param {boolean} isLocal - Indica se o número é local (DDD 83).
   * @returns {Object|null} Um objeto contendo `key` e `option`, ou null se não houver prefixo URA configurado.
   */
  function createURAOption(settings, ddd, number, display, isLocal) {
    if (!settings.uraPrefix) {
      return null;
    }

    const dddCode = isLocal ? settings.ddd083 : settings.dddOthers;
    const suffix = isLocal ? number : `${ddd}${number}`;
    const destination = `${dddCode}${suffix}`;
    const uniqueKey = `${settings.uraPrefix}-${destination}`;

    return {
      key: uniqueKey,
      option: {
        type: "ura",
        header: `URA (${settings.uraPrefix})`,
        number: display,
        raw: settings.uraPrefix,
        destination: destination,
      },
    };
  }

  /**
   * Cria uma opção de discagem direta usando código de operadora.
   * @param {Object} settings - As configurações da extensão.
   * @param {string} ddd - O código de área (DDD).
   * @param {string} number - O número local.
   * @param {string} display - O número formatado para exibição.
   * @param {boolean} isLocal - Indica se o número é local (DDD 83).
   * @returns {Object|null} Um objeto contendo `key` e `option`, ou null se não houver código configurado.
   */
  function createDirectWithCodeOption(settings, ddd, number, display, isLocal) {
    if ((isLocal && !settings.ddd083) || (!isLocal && !settings.dddOthers)) {
      return null;
    }

    const dddCode = isLocal ? settings.ddd083 : settings.dddOthers;
    const suffix = isLocal ? number : `${ddd}${number}`;
    const rawDirect = `${dddCode}${suffix}`;

    return {
      key: rawDirect,
      option: {
        type: "direct",
        header: `Direto (${dddCode})`,
        number: display,
        raw: rawDirect,
      },
    };
  }

  /**
   * Cria uma opção de discagem direta usando DDD (0 + DDD + número).
   * @param {string} ddd - O código de área (DDD).
   * @param {string} number - O número local.
   * @param {string} display - O número formatado para exibição.
   * @returns {Object} Um objeto contendo `key` e `option`.
   */
  function createDirectWithDDDOption(ddd, number, display) {
    const rawNormal = `0${ddd}${number}`;

    return {
      key: rawNormal,
      option: {
        type: "direct",
        header: `Direto (${ddd})`,
        number: display,
        raw: rawNormal,
      },
    };
  }

  /**
   * Gera todas as opções de discagem disponíveis com base nos números encontrados e nas configurações.
   * @param {Object} settings - As configurações da extensão.
   * @returns {Array<Object>} Um array de objetos de opções de discagem.
   * @remarks Combina opções de URA, discagem direta com código e discagem direta com DDD.
   */
  function generateDialOptions(settings) {
    const phones = scrapePhoneNumbersFromDOM();
    const options = new Map();

    phones.forEach(({ ddd, number }) => {
      const display = formatPhoneNumber(ddd, number);
      const isLocal = ddd === PHONE.DEFAULT_DDD;

      // 1. Discagem via URA
      const uraOption = createURAOption(
        settings,
        ddd,
        number,
        display,
        isLocal
      );

      if (uraOption) {
        options.set(uraOption.key, uraOption.option);
      }

      // 2. Discagem direta via código
      const directWithCodeOption = createDirectWithCodeOption(
        settings,
        ddd,
        number,
        display,
        isLocal
      );

      if (directWithCodeOption) {
        options.set(directWithCodeOption.key, directWithCodeOption.option);
      }

      // 3. Discagem direta via DDD
      const directWithDDDOption = createDirectWithDDDOption(
        ddd,
        number,
        display
      );

      options.set(directWithDDDOption.key, directWithDDDOption.option);
    });

    return Array.from(options.values());
  }

  /**
   * Extrai o ID do evento (chamado) da URL atual da página.
   * @returns {string|null} O ID do evento ou null se não encontrado.
   * @remarks Analisa o hash da URL em busca do parâmetro `eventId`.
   */
  function getEventIdFromURL() {
    try {
      const hashParts = window.location.hash.split("?");
      if (hashParts.length < 2) {
        return null;
      }

      const urlParams = new URLSearchParams(hashParts[1]);
      return urlParams.get("eventId");
    } catch (error) {
      console.warn("Falha ao extrair ID do evento da URL:", error);
      return null;
    }
  }

  /**
   * Cancela a chamada em andamento.
   * @async
   * @returns {Promise<boolean>} `true` se a chamada foi cancelada com sucesso.
   */
  async function triggerCancelCall() {
    return new Promise((resolve) => {
      chrome.runtime.sendMessage(
        { action: MESSAGE_ACTIONS.CANCEL_CALL },
        (response) => {
          if (chrome.runtime.lastError) {
            console.error(
              "[Assystant] Erro ao cancelar chamada:",
              chrome.runtime.lastError
            );
            resolve(false);
            return;
          }

          if (response?.status === "success") {
            console.log("[Assystant] Chamada cancelada com sucesso");
            resolve(true);
          } else {
            console.warn("[Assystant] Falha ao cancelar chamada:", response);
            resolve(false);
          }
        }
      );
    });
  }

  /**
   * Obtém o estado atual da chamada.
   * @async
   * @returns {Promise<string|null>} O ID da chamada atual ou null.
   */
  async function getCurrentCallState() {
    return new Promise((resolve) => {
      chrome.runtime.sendMessage(
        { action: MESSAGE_ACTIONS.GET_CALL_STATE },
        (response) => {
          if (chrome.runtime.lastError) {
            console.error(
              "[Assystant] Erro ao obter estado da chamada:",
              chrome.runtime.lastError
            );

            resolve(null);
            return;
          }

          resolve(response?.callId || null);
        }
      );
    });
  }

  /**
   * Aguarda por um período de tempo especificado.
   * @param {number} ms - Milissegundos para aguardar.
   * @returns {Promise<void>}
   */
  function delay(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  /**
   * Dispara uma solicitação de discagem enviando mensagem para o background script.
   * @param {Object} option - A opção de discagem selecionada.
   * @param {string} option.type - O tipo de chamada ("ura" ou "direct").
   * @param {string} option.raw - O número a ser discado.
   * @param {string} [option.destination] - O número de destino para chamadas URA.
   * @returns {void}
   * @remarks Para chamadas URA, valida se o ID do evento está disponível antes de prosseguir.
   */
  async function triggerDialRequest(option) {
    if (!option) {
      throw new Error("Opção de discagem inválida.");
    }

    const eventId = getEventIdFromURL();
    if (!eventId && option.type === "ura") {
      alert(
        "Não foi possível identificar o ID do chamado para vincular à chamada.\nAtualize a página e tente novamente."
      );

      return;
    }

    // Verifica se há uma chamada em andamento
    const currentCallId = await getCurrentCallState();
    if (currentCallId) {
      console.log(
        "[Assystant] Cancelando chamada em andamento antes de iniciar nova chamada"
      );

      // Cancela a chamada atual
      await triggerCancelCall();

      // Aguarda 4 segundos antes de iniciar a nova chamada
      console.log(
        "[Assystant] Aguardando 4 segundos antes de iniciar nova chamada..."
      );

      await delay(CALL_COOLDOWN_MS);
    }

    console.log(`Discando número: ${option.raw} (Tipo: ${option.type})`);

    const payload = {
      numberToDial: option.raw,
      destination: option.destination,
      callType: option.type,
      eventId: eventId,
    };

    chrome.runtime.sendMessage(
      {
        action: MESSAGE_ACTIONS.DIAL_NUMBER,
        payload: payload,
      },
      (response) => {
        if (chrome.runtime.lastError) {
          console.error(
            `[Assystant] Erro de comunicação:`,
            chrome.runtime.lastError
          );

          alert(
            "Ocorreu um erro interno de comunicação. Talvez atualizar a página do Instant resolva o problema." +
              "\nPor favor, atualize a página e tente novamente."
          );

          return;
        }

        if (!response) {
          console.error("[Assystant] Nenhuma resposta recebida do background");

          alert(
            "Não foi possível iniciar chamada: sem resposta da extensão." +
              "\nPor favor, atualize a página do Instant e tente novamente."
          );

          return;
        }

        if (response.status === "ignored") {
          console.log(
            `[Assystant] Tentativa de chamada ignorada durante cooldown (aguarde ${response.remainingSeconds}s)`
          );

          // Enfileira a chamada para ser executada após o cooldown
          queueCallRequest(option);
        } else if (response.status === "error") {
          if (response.message === "CALL_IN_PROGRESS") {
            console.log(
              `[Assystant] Chamada em andamento detectada (ID: ${response.callId})`
            );

            alert(
              `Já existe uma chamada em andamento. Encerre-a antes de iniciar uma nova.`
            );
          } else if (response === MESSAGE_RESPONSES.INSTANT_TAB_NOT_FOUND) {
            console.error("[Assystant] Aba do Instant não encontrada");

            alert(
              "Por favor, abra a aplicação Instant em uma aba para realizar chamadas."
            );
          } else if (
            response === MESSAGE_RESPONSES.FAILED_TO_FORWARD_DIAL_TO_INSTANT ||
            response.message ===
              MESSAGE_RESPONSES.FAILED_TO_FORWARD_DIAL_TO_INSTANT
          ) {
            console.error(
              "[Assystant] Falha ao encaminhar discagem para o Instant"
            );

            alert(
              "Falha ao iniciar chamada no Instant." +
                "\nCertifique-se de que a aplicação Instant está aberta e autenticada." +
                "\nCaso o problema persista, atualizar a página pode ajudar."
            );
          } else {
            console.error(
              "[Assystant] Erro ao processar solicitação de discagem:",
              response
            );

            alert(
              `Erro ao iniciar chamada: ${
                response.message || "erro desconhecido"
              }`
            );
          }
        } else if (response.status === "success") {
          console.log(
            `[Assystant] Chamada iniciada com sucesso (ID: ${response.callId})`
          );
        }
      }
    );
  }

  /**
   * Executa uma chamada enfileirada após o período de cooldown.
   * @returns {void}
   */
  function executeQueuedCall() {
    if (queuedCallOption) {
      const optionToExecute = queuedCallOption;

      queuedCallOption = null;
      cooldownTimerId = null;

      console.log(
        "[Assystant] Executando chamada enfileirada:",
        optionToExecute.raw
      );

      triggerDialRequest(optionToExecute);
    } else {
      cooldownTimerId = null;
    }
  }

  /**
   * Enfileira uma chamada para ser executada após o cooldown.
   * @param {Object} option - A opção de discagem a ser enfileirada.
   * @returns {void}
   */
  function queueCallRequest(option) {
    // Substitui a chamada enfileirada anterior, se houver
    queuedCallOption = option;

    // Se já existe um timer, não cria outro
    if (cooldownTimerId) {
      console.log(
        "[Assystant] Substituindo chamada enfileirada por:",
        option.raw
      );

      return;
    }

    console.log(
      `[Assystant] Enfileirando chamada para ${option.raw}, será executada em ${CALL_COOLDOWN_MS}ms`
    );

    cooldownTimerId = setTimeout(executeQueuedCall, CALL_COOLDOWN_MS);
  }

  /**
   * Injeta estilos CSS personalizados no documento se ainda não existirem.
   * @returns {void}
   * @remarks Define estilos para o botão Instant, popup de opções e elementos relacionados.
   */
  function injectStyles() {
    if (document.getElementById(SELECTORS.STYLES_ID)) {
      return;
    }

    const style = document.createElement("style");

    style.id = SELECTORS.STYLES_ID;
    style.textContent = `
      .instantIcon { background-image: ${ICON_INSTANT}; background-position: center; background-repeat: no-repeat; width: 16px; height: 16px; }
      #${SELECTORS.INSTANT_BUTTON_ID} .dijitButtonText { display: inline-block !important; padding: 0 4px; }
      #${SELECTORS.POPUP_ID} { display: none; position: fixed; z-index: 99999; background-color: #ffffff; border: 1px solid #b5bcc7; box-shadow: 0 2px 8px rgba(0,0,0,0.15); min-width: 200px; font-family: 'Segoe UI', Tahoma, sans-serif; font-size: 12px; border-radius: 2px; }
      .ass-popup-header { padding: 6px 12px; font-weight: 600; color: #666; background-color: #f9f9f9; border-bottom: 1px solid #eee; }
      .ass-popup-item { padding: 6px 12px; cursor: pointer; color: #333; display: flex; flex-direction: column; border-left: 3px solid transparent; }
      .ass-popup-item:hover { background-color: #e8f0fe; border-left-color: #1a73e8; }
      .ass-popup-item.ura-type { border-bottom: 1px solid #f5f5f5; }
      .ass-popup-item.cancel-call { background-color: #fff3e0; border-bottom: 2px solid #ff9800; }
      .ass-popup-item.cancel-call:hover { background-color: #ffe0b2; border-left-color: #f57c00; }
      .ass-item-head { font-weight: 600; color: #1a73e8; font-size: 11px; margin-bottom: 2px; }
      .ass-item-head.cancel { color: #f57c00; }
      .ass-item-num { font-size: 13px; color: #222; }
      .ass-no-data { padding: 8px 12px; color: #999; font-style: italic; }
    `;

    document.head.appendChild(style);
  }

  /**
   * Obtém o elemento popup existente ou cria um novo se não existir.
   * @returns {HTMLElement} O elemento do popup de opções de discagem.
   * @remarks Configura o listener para ocultar o popup quando o mouse sair.
   */
  function getOrCreatePopup() {
    let popup = document.getElementById(SELECTORS.POPUP_ID);
    if (!popup) {
      popup = document.createElement("div");
      popup.id = SELECTORS.POPUP_ID;
      popup.addEventListener("mouseleave", () => {
        popup.style.display = "none";
        isPopupOpen = false;
      });

      document.body.appendChild(popup);
    }

    return popup;
  }

  /**
   * Cria um elemento HTML para uma opção de discagem no popup.
   * @param {Object} option - A opção de discagem.
   * @param {HTMLElement} popup - O elemento popup que será ocultado após o clique.
   * @returns {HTMLElement} O elemento HTML da opção criado.
   * @remarks Configura o evento de clique para disparar a discagem e ocultar o popup.
   */
  function createPopupItem(option, popup) {
    const item = document.createElement("div");

    item.className = `ass-popup-item ${
      option.type.includes("ura") ? "ura-type" : ""
    }`;

    item.innerHTML = `
      <span class="ass-item-head">${option.header}</span>
      <span class="ass-item-num">${option.number}</span>
    `;

    item.onclick = (event) => {
      event.stopPropagation();
      triggerDialRequest(option);

      popup.style.display = "none";
      isPopupOpen = false;
    };

    return item;
  }

  /**
   * Cria o item de cancelamento de chamada para o popup.
   * @param {HTMLElement} popup - O elemento popup que será ocultado após o clique.
   * @returns {HTMLElement} O elemento HTML do item de cancelamento.
   */
  function createCancelCallItem(popup) {
    const item = document.createElement("div");

    item.className = "ass-popup-item cancel-call";

    item.innerHTML = `
      <span class="ass-item-head cancel">⛔ Encerrar Chamada</span>
      <span class="ass-item-num">Clique para desligar</span>
    `;

    item.onclick = async (event) => {
      event.stopPropagation();

      await triggerCancelCall();

      popup.style.display = "none";
      isPopupOpen = false;
    };

    return item;
  }

  /**
   * Atualiza o conteúdo do popup com as opções de discagem mais recentes.
   * @async
   * @param {HTMLElement} popup - O elemento popup a ser atualizado.
   * @returns {Promise<void>}
   * @remarks Carrega configurações e gera opções dinamicamente cada vez que é chamado.
   */
  async function refreshPopupContent(popup) {
    popup.innerHTML = `<div class="ass-popup-header">Ligar para:</div>`;

    // Verifica se há uma chamada em andamento
    const currentCallId = await getCurrentCallState();

    // Se houver uma chamada em andamento, adiciona o item de cancelamento
    if (currentCallId) {
      const cancelItem = createCancelCallItem(popup);
      popup.appendChild(cancelItem);
    }

    const settings = await loadSettings();
    const options = generateDialOptions(settings);

    if (options.length === 0) {
      const noData = document.createElement("div");

      noData.className = "ass-no-data";
      noData.textContent = "Nenhum número encontrado.";

      popup.appendChild(noData);

      return;
    }

    const fragment = document.createDocumentFragment();
    options.forEach((option) => {
      const item = createPopupItem(option, popup);

      fragment.appendChild(item);
    });

    popup.appendChild(fragment);
  }

  /**
   * Configura os event listeners do botão Instant para exibir/ocultar o popup.
   * @param {HTMLElement} container - O elemento container do botão.
   * @returns {void}
   * @remarks Gerencia eventos de mouseenter e mouseleave com delay para melhor UX.
   */
  function setupButtonListeners(container) {
    let leaveTimeout;

    container.addEventListener("mouseenter", async () => {
      clearTimeout(leaveTimeout);

      // Se o popup já está aberto, apenas atualiza o conteúdo
      if (isPopupOpen) {
        console.log("[Assystant] Popup já está aberto, atualizando conteúdo");
        try {
          const popup = document.getElementById(SELECTORS.POPUP_ID);
          if (popup) {
            await refreshPopupContent(popup);
          }
        } catch (error) {
          console.error("[Assystant] Erro ao atualizar popup:", error);
        }
        return;
      }

      isPopupOpen = true;

      try {
        const popup = getOrCreatePopup();
        await refreshPopupContent(popup);

        const rect = container.getBoundingClientRect();

        popup.style.left = `${rect.left}px`;
        popup.style.top = `${rect.bottom + 2}px`;
        popup.style.display = "block";
      } catch (error) {
        console.error("[Assystant] Erro ao abrir popup:", error);
        isPopupOpen = false;
      }
    });

    container.addEventListener("mouseleave", () => {
      const popup = document.getElementById(SELECTORS.POPUP_ID);
      if (popup) {
        if (!popup.matches(":hover")) {
          popup.style.display = "none";
          isPopupOpen = false;
        }
      }
    });
  }

  /**
   * Cria o elemento HTML do botão Instant com ícone e texto.
   * @returns {HTMLElement} O elemento do botão criado.
   * @remarks Aplica classes Dijit para compatibilidade com a interface Assyst.
   */
  function createInstantButton() {
    const container = document.createElement("span");

    container.className = "dijit dijitReset dijitInline dijitButton";
    container.id = SELECTORS.INSTANT_BUTTON_ID;
    container.setAttribute("role", "presentation");
    container.style.marginLeft = "2px";

    container.innerHTML = `
      <span class="dijitReset dijitInline dijitButtonNode" role="presentation" style="display:inline-flex; align-items:center; gap:6px;">
        <span class="dijitReset dijitStretch dijitButtonContents" role="button" tabindex="-1" title="Instant Call">
          <span class="dijitReset dijitInline dijitIcon axiosToolBarIcon instantIcon"></span>
          <span class="dijitReset dijitInline dijitButtonText">Instant</span>
        </span>
      </span>
    `;

    setupButtonListeners(container);

    return container;
  }

  /**
   * Verifica se a página atual é uma página de evento no Assyst.
   * @returns {boolean} `true` se estiver em uma página de evento, caso contrário `false`.
   * @remarks Analisa a URL em busca dos parâmetros `dispatch=getEvent` e `eventId`.
   */
  function isEventPage() {
    const { href, hash } = window.location;

    // Verifica na URL principal e no hash (decodificado)
    const url = href + decodeURIComponent(hash);
    return url.includes("dispatch=getEvent") && url.includes("eventId=");
  }

  /**
   * Tenta injetar o botão Instant na barra de ações da página de evento.
   * @returns {void}
   * @remarks Só injeta se estiver em uma página de evento e o botão ainda não existir.
   */
  function tryInjectButton() {
    if (!isEventPage()) {
      return;
    }

    const actionBar = document.querySelector(SELECTORS.ACTION_BAR);
    const buttonExists = document.getElementById(SELECTORS.INSTANT_BUTTON_ID);

    if (actionBar && !buttonExists) {
      injectStyles();

      actionBar.appendChild(createInstantButton());
    }
  }

  /**
   * Remove todos os elementos de UI injetados pela extensão (botão e popup).
   * @returns {void}
   * @remarks Chamado quando o usuário navega para fora de uma página de evento.
   */
  function removeUIElements() {
    const button = document.getElementById(SELECTORS.INSTANT_BUTTON_ID);
    const popup = document.getElementById(SELECTORS.POPUP_ID);

    if (button) {
      button.remove();
    }

    if (popup) {
      popup.remove();
      isPopupOpen = false;
    }
  }

  /**
   * Garante que o estado do botão esteja correto com base na página atual.
   * @returns {void}
   * @remarks Injeta o botão se estiver em página de evento sem botão, ou remove se não estiver.
   */
  function ensureButtonState() {
    const isOnEventPage = isEventPage();
    const buttonExists = document.getElementById(SELECTORS.INSTANT_BUTTON_ID);

    if (isOnEventPage && !buttonExists) {
      tryInjectButton();
    } else if (!isOnEventPage && buttonExists) {
      removeUIElements();
    }
  }

  /**
   * Observa mudanças no DOM para reagir a navegação SPA e garantir o estado correto do botão.
   * @returns {void}
   * @remarks Usa MutationObserver para detectar mudanças na estrutura do documento.
   */
  function observeDOMMutations() {
    const observer = new MutationObserver(() => {
      ensureButtonState();
    });

    observer.observe(document.body, {
      childList: true,
      subtree: true,
    });
  }

  /**
   * Inicializa o content script do Assystant.
   * @returns {void}
   * @remarks Ponto de entrada principal que configura o estado inicial e inicia a observação do DOM.
   */
  function initialize() {
    ensureButtonState();
    observeDOMMutations();
  }

  initialize();
})();
