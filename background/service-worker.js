(() => {
  "use strict";

  const STORAGE_SETTINGS_KEY = "settings";

  const INSTANT_URL_PATTERN = "https://lanlink.instant.com.br/main*";

  const CALL_COOLDOWN_MS = 4000; // 4 segundos de espera após o término da chamada

  const MESSAGE_ACTIONS = {
    DIAL_NUMBER: "DIAL_NUMBER",
    EXECUTE_DIAL: "EXECUTE_DIAL",
    CANCEL_CALL: "CANCEL_CALL",
    CALL_ENDED: "CALL_ENDED",
    GET_CALL_STATE: "GET_CALL_STATE",
  };

  const MESSAGE_RESPONSES = {
    INSTANT_TAB_NOT_FOUND: "INSTANT_TAB_NOT_FOUND",
    FAILED_TO_FORWARD_DIAL_TO_INSTANT: "FAILED_TO_FORWARD_DIAL_TO_INSTANT",
  };

  // Define as configurações padrão.
  // Essas configurações serão usadas na primeira instalação da extensão
  //
  // uraDelaySec: 5 segundos parece ser um tempo razoável para aguardar a URA atender.
  // dtmfSpeedMs: 500 ms entre cada tom DTMF, para garantir que o sistema URA reconheça os tons.
  // Pode ser ajustado conforme necessário. Valores menores diminuem o tempo total da discagem,
  // mas podem causar falhas na discagem se a URA não reconhecer os tons DTMF enviados muito rapidamente.
  // Além disso, a URA pode ter o tempo de resposta comprometido, seja por lentidão na rede ou outros fatores,
  // o que pode exigir tempos maiores para garantir a confiabilidade.
  const DEFAULT_SETTINGS = {
    uraPrefix: "83010",
    ddd083: "7702",
    dddOthers: "7701",
    uraDelaySec: 5,
    dtmfSpeedMs: 500,
  };

  let instantTabId = null;
  let currentCallId = null;
  let lastCallEndTime = null;

  /**
   * Garante que as configurações padrão estejam presentes no armazenamento local do Chrome.
   *
   * Esta função verifica se as configurações existem no armazenamento e as valida.
   * Se nenhuma configuração existir (primeira instalação), define as configurações padrão.
   * Se as configurações existirem mas estiverem faltando algumas propriedades, mescla-as com
   * os valores padrão e atualiza o armazenamento apenas se forem necessárias alterações.
   *
   * @async
   * @function ensureDefaultSettings
   * @returns {Promise<void>}
   */
  async function ensureDefaultSettings() {
    try {
      const result = await chrome.storage.local.get(STORAGE_SETTINGS_KEY);
      const existing = result[STORAGE_SETTINGS_KEY];

      if (!existing || typeof existing !== "object") {
        // Primeira instalação: define as configurações padrão.
        await chrome.storage.local.set({
          [STORAGE_SETTINGS_KEY]: DEFAULT_SETTINGS,
        });

        return;
      }

      // Verifica se há alguma configuração faltando e define o padrão para ela
      const needsUpdate = Object.keys(DEFAULT_SETTINGS).some(
        (key) => !(key in existing)
      );
      if (needsUpdate) {
        const merged = { ...DEFAULT_SETTINGS, ...existing };
        await chrome.storage.local.set({ [STORAGE_SETTINGS_KEY]: merged });

        console.log(
          "[Assystant] Configurações atualizadas com valores padrão faltantes"
        );
      }
    } catch (error) {
      console.error("[Assystant] Erro ao definir configurações padrão:", error);
    }
  }

  /**
   * Gera um ID único para cada chamada usando crypto.randomUUID().
   * @returns {string} Um ID único no formato UUID v4.
   */
  function generateCallId() {
    return `call_${crypto.randomUUID()}`;
  }

  /**
   * Localiza e retorna a aba do Chrome que corresponde à aplicação Instant.
   *
   * Mantém o estado da aba para reutilização. Se a aba não existir mais, procura por uma nova.
   *
   * @async
   * @function findInstantTab
   * @returns {Promise<chrome.tabs.Tab|null>} Uma Promise que resolve para o objeto da aba correspondente,
   *                                          ou null se nenhuma aba for encontrada.
   */
  async function findInstantTab() {
    if (instantTabId) {
      try {
        return await chrome.tabs.get(instantTabId);
      } catch (error) {
        // A aba não existe mais, então vamos procurar uma nova.
        console.log(
          `[Assystant] Aplicação Instant na aba de ID: ${instantTabId} não foi encontrada. Procurando uma nova...`
        );
      }
    }

    // Se não houver um ID de aba ou a aba anterior não for mais válida, procure uma nova.
    try {
      const tabs = await chrome.tabs.query({
        url: INSTANT_URL_PATTERN,
      });

      if (tabs.length > 0) {
        instantTabId = tabs[0].id;

        console.log(
          `[Assystant] Aplicação Instant encontrada na aba de ID: ${instantTabId}`
        );

        return tabs[0];
      } else {
        // Nenhuma aba do Instant foi encontrada, abre uma nova
        console.log(
          "[Assystant] Nenhuma aba do Instant encontrada, abrindo uma nova..."
        );

        const newTab = await chrome.tabs.create({
          url: "https://lanlink.instant.com.br/main",
          active: false, // Não sai da página do Assyst
        });

        instantTabId = newTab.id;

        console.log(
          `[Assystant] Nova aba do Instant criada com ID: ${instantTabId}, aguardando carregamento...`
        );

        // Aguarda o carregamento completo da aba antes de retornar.
        // Isso permite que a sessão seja restaurada automaticamente se o usuário já estiver logado, permitindo que
        // o fluxo continue sem interrupções.
        return new Promise((resolve) => {
          const listener = (tabId, changeInfo, tab) => {
            if (tabId === newTab.id && changeInfo.status === "complete") {
              chrome.tabs.onUpdated.removeListener(listener);

              console.log(
                `[Assystant] Aba do Instant (ID: ${instantTabId}) carregada completamente`
              );

              resolve(tab);
            }
          };

          chrome.tabs.onUpdated.addListener(listener);

          // Timeout de segurança: se a aba não carregar em 20 segundos, retorna mesmo assim
          setTimeout(() => {
            chrome.tabs.onUpdated.removeListener(listener);

            console.warn(
              `[Assystant] Timeout ao aguardar carregamento da aba ${instantTabId}, retornando mesmo assim`
            );

            resolve(newTab);
          }, 20000);
        });
      }
    } catch (error) {
      console.log(
        "[Assystant] Não foi possível localizar ou criar a aplicação Instant:",
        error
      );

      instantTabId = null;
      return null;
    }
  }

  /**
   * Processa uma solicitação de discagem encaminhando-a para uma aba ativa do Instant.
   *
   * Busca por uma aba disponível do Instant e envia uma mensagem para executar a ação de discagem.
   *
   * @async
   * @function handleDialRequest
   * @param {Object} payload - O payload da solicitação de discagem contendo os dados necessários para a operação.
   * @returns {Promise<void>}
   */
  async function handleDialRequest(payload) {
    console.log("[Assystant] Processando solicitação de discagem:", payload);

    // Previne múltiplas chamadas simultâneas
    if (currentCallId) {
      console.warn(
        `[Assystant] Já existe uma chamada em andamento (ID: ${currentCallId}). Abortando nova solicitação.`
      );

      return {
        status: "error",
        message: "CALL_IN_PROGRESS",
        callId: currentCallId,
      };
    }

    // Verifica o período de cooldown após o término da última chamada
    if (lastCallEndTime) {
      const timeSinceLastCall = Date.now() - lastCallEndTime;
      if (timeSinceLastCall < CALL_COOLDOWN_MS) {
        const remainingTime = Math.ceil(
          (CALL_COOLDOWN_MS - timeSinceLastCall) / 1000
        );

        console.log(
          `[Assystant] Período de cooldown ativo, ignorando tentativa de chamada (aguarde ${remainingTime}s)`
        );

        return {
          status: "ignored",
          message: "CALL_COOLDOWN_ACTIVE",
          remainingSeconds: remainingTime,
        };
      }
    }

    const tab = await findInstantTab();
    if (!tab) {
      console.log(
        "[Assystant] Não foi possível localizar nenhuma aba do Instant para processar a solicitação de discagem."
      );

      return MESSAGE_RESPONSES.INSTANT_TAB_NOT_FOUND;
    }

    try {
      // Gera um ID único para esta chamada
      const callId = generateCallId();
      currentCallId = callId;

      // Encaminha a solicitação de discagem para a aba do Instant
      const response = await chrome.tabs.sendMessage(tab.id, {
        action: MESSAGE_ACTIONS.EXECUTE_DIAL,
        data: { ...payload, callId },
      });

      // Verifica se a mensagem foi recebida e processada com sucesso
      if (!response || response.status !== "success") {
        console.error(
          `[Assystant] Falha ao executar discagem no Instant:`,
          response
        );

        currentCallId = null;

        return {
          status: "error",
          message: MESSAGE_RESPONSES.FAILED_TO_FORWARD_DIAL_TO_INSTANT,
        };
      }

      console.log(
        `[Assystant] Solicitação de discagem encaminhada para o Instant na aba ${tab.id} com ID: ${callId}`
      );

      return { status: "success", callId };
    } catch (error) {
      console.error(
        `[Assystant] Erro ao encaminhar solicitação de discagem para o Instant na aba ${tab.id}:`,
        error
      );

      // Limpa o estado em caso de erro
      currentCallId = null;

      return {
        status: "error",
        message: MESSAGE_RESPONSES.FAILED_TO_FORWARD_DIAL_TO_INSTANT,
        error: error.message,
      };
    }
  }

  /**
   * Cancela a chamada em andamento.
   * @async
   * @returns {Promise<Object>} Status da operação de cancelamento.
   */
  async function handleCancelCall() {
    if (!currentCallId) {
      console.log("[Assystant] Nenhuma chamada em andamento para cancelar.");
      return { status: "error", message: "NO_ACTIVE_CALL" };
    }

    const callIdToCancel = currentCallId;
    const tab = await findInstantTab();
    if (!tab) {
      console.log(
        "[Assystant] Não foi possível localizar a aba do Instant para cancelar a chamada."
      );
      // Limpa o estado local mesmo sem a aba, pois não há como cancelar
      currentCallId = null;
      return { status: "error", message: "INSTANT_TAB_NOT_FOUND" };
    }

    try {
      const response = await chrome.tabs.sendMessage(tab.id, {
        action: MESSAGE_ACTIONS.CANCEL_CALL,
        data: { callId: callIdToCancel },
      });

      console.log(
        `[Assystant] Cancelamento de chamada ${callIdToCancel} solicitado`
      );

      // Limpa o estado apenas se o cancelamento foi bem-sucedido
      if (response?.status === "success") {
        currentCallId = null;
        lastCallEndTime = Date.now();
        return { status: "success" };
      } else {
        console.warn(
          `[Assystant] Falha ao cancelar chamada ${callIdToCancel}:`,
          response
        );

        return { status: "error", message: "CANCEL_FAILED", response };
      }
    } catch (error) {
      console.error(
        `[Assystant] Erro ao cancelar chamada na aba ${tab.id}:`,
        error
      );

      // Em caso de erro na comunicação, mantém o estado pois não sabemos se a chamada foi cancelada
      // A chamada pode ainda estar ativa no Instant.
      // currentCallId = null;

      return {
        status: "error",
        message: "COMMUNICATION_ERROR",
        error: error.message,
      };
    }
  }

  /**
   * Trata a notificação de que uma chamada foi encerrada.
   * @param {string} callId - O ID da chamada que foi encerrada.
   * @returns {Object} Status da operação.
   */
  function handleCallEnded(callId) {
    if (!callId) {
      console.warn("[Assystant] Notificação de término de chamada sem callId");

      return { status: "error", message: "MISSING_CALL_ID" };
    }

    if (currentCallId === callId) {
      console.log(`[Assystant] Chamada ${callId} encerrada`);
      currentCallId = null;
      lastCallEndTime = Date.now();
      return { status: "success" };
    } else if (currentCallId) {
      console.warn(
        `[Assystant] Tentativa de encerrar chamada ${callId}, mas a chamada atual é ${currentCallId}`
      );

      return { status: "error", message: "CALL_ID_MISMATCH" };
    } else {
      console.log(
        `[Assystant] Notificação de término de chamada ${callId} recebida, mas não há chamada ativa`
      );

      // Atualiza lastCallEndTime mesmo se currentCallId já foi limpo
      // para garantir que o cooldown funcione
      lastCallEndTime = Date.now();

      return { status: "success" };
    }
  }

  /**
   * Manipula mensagens recebidas da extensão do Chrome e as direciona para os manipuladores apropriados.
   *
   * @param {Object} message - O objeto de mensagem recebido.
   * @param {string} [message.action] - O tipo de ação a ser executada.
   * @param {*} [message.payload] - Os dados de payload associados à mensagem.
   * @returns {boolean} Indica se o canal de comunicação deve ser mantido aberto.
   */
  function handleChromeMessage(message, _sender, sendResponse) {
    if (message?.action === MESSAGE_ACTIONS.DIAL_NUMBER) {
      handleDialRequest(message.payload)
        .then((response) => {
          sendResponse(response);
        })
        .catch((error) => {
          console.error(
            "[Assystant] Erro inesperado em handleDialRequest:",
            error
          );

          sendResponse({
            status: "error",
            message: "UNEXPECTED_ERROR",
            error: error.message,
          });
        });

      return true; // Mantém o canal aberto para a resposta assíncrona
    }

    if (message?.action === MESSAGE_ACTIONS.CANCEL_CALL) {
      handleCancelCall()
        .then((response) => {
          sendResponse(response);
        })
        .catch((error) => {
          console.error(
            "[Assystant] Erro inesperado em handleCancelCall:",
            error
          );

          sendResponse({
            status: "error",
            message: "UNEXPECTED_ERROR",
            error: error.message,
          });
        });

      return true;
    }

    if (message?.action === MESSAGE_ACTIONS.CALL_ENDED) {
      const result = handleCallEnded(message.payload?.callId);
      sendResponse(result);

      return false;
    }

    if (message?.action === MESSAGE_ACTIONS.GET_CALL_STATE) {
      sendResponse({ status: "success", callId: currentCallId });

      return false;
    }

    // Mensagem desconhecida
    console.warn("[Assystant] Ação de mensagem desconhecida:", message?.action);

    sendResponse({ status: "error", message: "UNKNOWN_ACTION" });

    return false;
  }

  /**
   * Manipula o evento de instalação da extensão.
   * Quando a extensão é instalada pela primeira vez, garante que as configurações padrão sejam definidas.
   *
   * @param {Object} details - O objeto de detalhes fornecido pelo evento.
   * @returns {void}
   */
  function handleExtensionInstalled(details) {
    if (details.reason === chrome.runtime.OnInstalledReason.INSTALL) {
      ensureDefaultSettings();
    }
  }

  /**
   * Inicializa o service worker configurando os manipuladores de eventos e garantindo as configurações padrão.
   * Esta função deve ser chamada quando o service worker é iniciado.
   * @returns {void}
   */
  function initialize() {
    chrome.runtime.onMessage.addListener(handleChromeMessage);
    chrome.runtime.onInstalled.addListener(handleExtensionInstalled);

    ensureDefaultSettings();
  }

  initialize();
})();
