(() => {
  "use strict";

  const SELECTORS = {
    PHONE_DISPLAY: "#phone-display",
    DIAL_BUTTON: "#phone-dial",
    DIAL_PAD_TOGGLE: "#dialpad-toggle",
    ACTIVE_CALL_DIAL_PAD: "#dialpad-oncall",
    DTMF_BUTTON_PATTERN: "button[id$='-phone-1']",
    HANG_UP_BUTTON: "button[id$='-phone-cancel']",
    HANG_UP_BUTTON_IDLE: "#phone-cancel",
  };

  const DTMF = {
    STAR: "*",
    HASH: "#",
    STAR_SUFFIX: "star",
    HASH_SUFFIX: "hash",
    TERMINATOR: "#",
  };

  const CALL_TYPES = {
    URA: "ura",
    DIRECT: "direct",
  };

  const MESSAGE_ACTIONS = {
    EXECUTE_DIAL: "EXECUTE_DIAL",
    CANCEL_CALL: "CANCEL_CALL",
    CALL_ENDED: "CALL_ENDED",
  };

  let currentCallId = null;
  let hangUpButtonObserver = null;
  let callExecutionInProgress = false;
  let pendingCallAfterReload = null;

  /**
   * Cria uma `Promise` que resolve após um atraso especificado.
   * @param {number} ms - Milissegundos para aguardar.
   * @returns {Promise<void>}
   */
  function delay(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  /**
   * Carrega as configurações do armazenamento local do Chrome.
   * @returns {Promise<Object>} As configurações carregadas ou um objeto vazio
   * caso as configurações não existam ou ocorra um erro.
   */
  async function loadSettings() {
    try {
      const result = await chrome.storage.local.get("settings");
      return result.settings || {};
    } catch (error) {
      console.error(
        "[Assystant] Erro ao carregar configurações do armazenamento local:",
        error
      );

      return {};
    }
  }

  /**
   * Verifica se um elemento está visível na página.
   * @param {HTMLElement} element - O elemento a ser verificado.
   * @returns {boolean} `true` se o elemento estiver visível, caso contrário `false`.
   * @remarks Um elemento também é considerado invisível se o seu `offsetParent` for `null`.
   */
  function isElementVisible(element) {
    return element && element.offsetParent !== null;
  }

  /**
   * Define o valor de um elemento de entrada e dispara eventos de `input` e `change`.
   * @param {HTMLInputElement|HTMLTextAreaElement} element - O elemento de entrada a ser atualizado.
   * @param {string} value - O valor a ser definido no elemento.
   */
  function triggerInputEvents(element, value) {
    element.value = value;

    // Dispara eventos para notificar a aplicação sobre a mudança de valor.
    element.dispatchEvent(new Event("input", { bubbles: true }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
  }

  /**
   * Assegura que o teclado de discagem esteja visível, tentando exibi-lo se estiver oculto.
   * @param {boolean} isActive - Indica se deve verificar o teclado de discagem ativo durante uma chamada.
   * @returns {Promise<boolean>} `true` se o teclado de discagem estiver visível, caso contrário `false`.
   * @remarks Tenta exibir o teclado de discagem até 3 vezes, aguardando 500ms entre as tentativas.
   */
  async function ensureDialPadVisible(isActive = true) {
    const maxRetries = 3;
    const animationDelay = 500;

    const selector = isActive
      ? SELECTORS.ACTIVE_CALL_DIAL_PAD
      : SELECTORS.PHONE_DISPLAY;

    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      // Verifica se o teclado de discagem já está visível, se sim, retorna imediatamente.
      const dialPad = document.querySelector(selector);
      if (isElementVisible(dialPad)) {
        return true;
      }

      console.log(
        `[Assystant] Teclado de discagem oculto (tentativa ${attempt}/${maxRetries}), exibindo-o manualmente...`
      );

      // Clica no botão de alternância para mostrar o teclado de discagem.
      const dialPadToggle = document.querySelector(SELECTORS.DIAL_PAD_TOGGLE);
      if (dialPadToggle) {
        dialPadToggle.click();

        // Aguarda pela conclusão de qualquer animação UI antes de prosseguir com a discagem.
        await delay(animationDelay);
      } else {
        console.warn(
          "[Assystant] Botão de alternância do teclado de discagem não encontrado"
        );

        continue; // Não faz sentido tentar novamente se o botão não existir.
      }
    }

    console.warn(
      "[Assystant] Não foi possível localizar o teclado de discagem após múltiplas tentativas"
    );

    return false;
  }

  /**
   * Inicia uma ligação direta para um número de telefone colando-o no display e clicando no botão de discagem.
   * @param {*} number - O número de telefone a ser discado.
   * @returns {Promise<boolean>} `true` se a discagem foi iniciada com sucesso, caso contrário `false`.
   */
  async function dialPhoneNumber(number) {
    const maxRetries = 3;
    const retryDelay = 500;

    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      console.log(
        `[Assystant] Tentativa ${attempt}/${maxRetries} de localizar elementos de discagem`
      );

      // Procura por elementos de dialpad em diferentes contextos
      let dialButton = document.querySelector(SELECTORS.DIAL_BUTTON);
      let displayInput = document.querySelector(SELECTORS.PHONE_DISPLAY);

      // Se não encontrou, tenta procurar em iframes ou contextos alternativos
      if (!dialButton || !displayInput) {
        // Tenta encontrar dentro de div-dialpad-precall (modo idle)
        const dialpadPrecall = document.querySelector("#div-dialpad-precall");
        if (dialpadPrecall) {
          dialButton = dialpadPrecall.querySelector(SELECTORS.DIAL_BUTTON);
          displayInput = dialpadPrecall.querySelector(SELECTORS.PHONE_DISPLAY);
        }
      }

      if (!dialButton || !displayInput) {
        console.warn(
          `[Assystant] Elementos não encontrados na tentativa ${attempt}/${maxRetries}`
        );

        if (attempt < maxRetries) {
          // Garante que o teclado de discagem esteja visível antes de tentar novamente
          await ensureDialPadVisible(false);
          await delay(retryDelay);

          continue;
        }

        console.error(
          "[Assystant] Não foi possível encontrar os elementos do teclado de discagem após múltiplas tentativas."
        );

        return false;
      }

      // Verifica se os elementos estão visíveis
      if (!isElementVisible(dialButton) || !isElementVisible(displayInput)) {
        console.warn(
          `[Assystant] Elementos encontrados mas não visíveis na tentativa ${attempt}/${maxRetries}`
        );

        if (attempt < maxRetries) {
          await ensureDialPadVisible(false);
          await delay(retryDelay);

          continue;
        }

        console.error(
          "[Assystant] Elementos do teclado de discagem não estão visíveis."
        );

        return false;
      }

      // Define o número no display de telefone e dispara eventos necessários.
      triggerInputEvents(displayInput, number);

      console.log("[Assystant] Clicando para discar o número:", number);

      // Clica no botão de discagem para iniciar a chamada.
      dialButton.click();

      return true;
    }

    return false;
  }

  /**
   * Obtém o ID da chamada ativa com base no botão DTMF visível.
   * @returns {string|null} O ID da chamada ativa, ou `null` se não encontrado.
   */
  function getActiveCallId() {
    // Encontra o botão DTMF visível para identificar a chamada ativa.
    const visibleDtmfButton = Array.from(
      document.querySelectorAll(SELECTORS.DTMF_BUTTON_PATTERN)
    ).find((btn) => isElementVisible(btn));

    // Extrai o ID da chamada do ID do botão DTMF visível.
    if (visibleDtmfButton?.id) {
      const parts = visibleDtmfButton.id.split("-phone-");
      // O ID da chamada é a parte antes de "-phone-".
      if (parts.length >= 2) {
        return parts[0];
      }
    }

    return null;
  }

  /**
   * Obtém o ID da chamada ativa com mecanismo de retry.
   * @param {number} maxRetries - Número máximo de tentativas (padrão: 3).
   * @param {number} retryDelay - Delay entre tentativas em ms (padrão: 1000).
   * @returns {Promise<string|null>} O ID da chamada ativa, ou `null` se não encontrado.
   */
  async function getActiveCallIdWithRetry(maxRetries = 3, retryDelay = 1000) {
    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      const callId = getActiveCallId();
      if (callId) {
        return callId;
      }

      if (attempt < maxRetries) {
        console.warn(
          `[Assystant] ID da chamada não encontrado (tentativa ${attempt}/${maxRetries}), tentando novamente...`
        );

        await delay(retryDelay);
      }
    }

    console.error(
      `[Assystant] ID da chamada não encontrado após ${maxRetries} tentativas`
    );

    return null;
  }

  /**
   * Obtém o sufixo do botão DTMF baseado no caractere.
   * @param {*} char - O caractere DTMF.
   * @returns {string} O sufixo do botão DTMF correspondente.
   */
  function getDTMFButtonSuffix(char) {
    if (char === DTMF.STAR) {
      return DTMF.STAR_SUFFIX;
    }

    if (char === DTMF.HASH) {
      return DTMF.HASH_SUFFIX;
    }

    return char;
  }

  /**
   * Envia um único tom DTMF clicando no botão correspondente.
   * @param {*} char - O caractere DTMF.
   * @param {*} callId - O ID da chamada ativa.
   * @returns {Promise<boolean>} `true` se o tom foi enviado com sucesso, caso contrário `false`.
   */
  async function sendSingleDTMFTone(char, callId) {
    const suffix = getDTMFButtonSuffix(char);
    const buttonId = `${callId}-phone-${suffix}`;

    // Seleciona o botão DTMF correspondente.
    const button = document.getElementById(buttonId);
    if (!button) {
      console.error(
        `[Assystant] Botão DTMF não encontrado para '${char}' (ID: ${buttonId})`
      );

      return false;
    }

    // Envia o tom DTMF clicando no botão.
    button.click();

    return true;
  }

  /**
   * Envia uma sequência de tons DTMF.
   * @param {*} sequence - A sequência de caracteres DTMF.
   * @param {*} dtmfSpeedMs - O tempo em milissegundos para aguardar entre os tons DTMF.
   * @returns {Promise<boolean>} `true` se a sequência foi enviada com sucesso, caso contrário `false`.
   */
  async function sendDTMFSequence(sequence, dtmfSpeedMs) {
    if (!sequence) {
      return false;
    }

    console.log("[Assystant] Enviando sequência DTMF:", sequence);

    // Garante que o teclado de discagem esteja visível antes de enviar DTMF.
    const dialPadVisible = await ensureDialPadVisible();
    if (!dialPadVisible) {
      return false;
    }

    // Envia cada caractere DTMF na sequência.
    for (const char of sequence) {
      // Obtém o ID da chamada ativa com retry para reforçar a resiliência.
      const callId = await getActiveCallIdWithRetry();
      if (!callId) {
        console.error("[Assystant] ID da chamada não encontrado.");
        return false;
      }

      // Envia o tom DTMF para o caractere atual.
      if (!(await sendSingleDTMFTone(char, callId))) {
        return false;
      }

      // Aguarda o tempo configurado entre os tons DTMF.
      await delay(dtmfSpeedMs);
    }

    return true;
  }

  /**
   * Limpa o observador de botão de desligar.
   */
  function cleanupHangUpObserver() {
    if (hangUpButtonObserver) {
      hangUpButtonObserver.disconnect();
      hangUpButtonObserver = null;
      console.log("[Assystant] Observador de botão de desligar removido");
    }
  }

  /**
   * Notifica o background script que a chamada foi encerrada.
   * @param {string} callId - O ID da chamada que foi encerrada.
   */
  function notifyCallEnded(callId) {
    if (!callId) {
      return;
    }

    // Previne múltiplas notificações para a mesma chamada
    // Permite notificação se currentCallId for null (já foi limpo) ou se corresponder ao callId
    if (currentCallId !== null && currentCallId !== callId) {
      console.warn(
        `[Assystant] Tentativa de notificar término da chamada ${callId}, mas a chamada atual é ${currentCallId}`
      );

      return;
    }

    // Se currentCallId já é null, a notificação pode ter sido enviada, mas permite reenvio para garantir
    if (currentCallId === null) {
      console.log(
        `[Assystant] Notificando término da chamada ${callId} (estado local já limpo)`
      );
    }

    chrome.runtime.sendMessage(
      {
        action: MESSAGE_ACTIONS.CALL_ENDED,
        payload: { callId },
      },
      (response) => {
        if (chrome.runtime.lastError) {
          console.error(
            `[Assystant] Erro ao notificar término de chamada:`,
            chrome.runtime.lastError
          );
        } else if (response?.status === "success") {
          console.log(
            `[Assystant] Notificação de término de chamada ${callId} confirmada`
          );
        }
      }
    );

    console.log(
      `[Assystant] Notificação de término de chamada ${callId} enviada`
    );
    currentCallId = null;
    cleanupHangUpObserver();
  }

  /**
   * Configura o observador para o botão de desligar.
   * @param {string} callId - O ID da chamada em andamento.
   */
  function setupHangUpObserver(callId) {
    // Remove observador anterior se existir
    cleanupHangUpObserver();

    console.log(
      `[Assystant] Configurando observador de desligamento para chamada ${callId}`
    );

    // Cria um novo observador para detectar quando os botões de desligar aparecem
    hangUpButtonObserver = new MutationObserver(() => {
      // Verifica se a chamada ainda é a mesma
      if (currentCallId !== callId) {
        console.log(
          `[Assystant] Observador detectou mudança de chamada, limpando observador`
        );

        cleanupHangUpObserver();

        return;
      }

      // Procura pelo botão de desligar durante a chamada
      const hangUpButtons = document.querySelectorAll(SELECTORS.HANG_UP_BUTTON);

      hangUpButtons.forEach((button) => {
        if (
          button &&
          isElementVisible(button) &&
          !button.dataset.assystantListener
        ) {
          button.dataset.assystantListener = "true";

          button.addEventListener(
            "click",
            () => {
              console.log(
                `[Assystant] Botão de desligar clicado para a chamada ${callId}`
              );

              notifyCallEnded(callId);
            },
            { once: true }
          );
        }
      });

      // Também verifica o botão idle (quando não há chamada)
      const idleButton = document.querySelector(SELECTORS.HANG_UP_BUTTON_IDLE);
      if (idleButton && isElementVisible(idleButton)) {
        // A presença do botão idle visível significa que não há chamada em andamento
        if (currentCallId === callId) {
          console.log(
            `[Assystant] Chamada ${callId} encerrada (botão idle detectado)`
          );

          notifyCallEnded(callId);
        }
      }
    });

    // Começa a observar mudanças no DOM
    hangUpButtonObserver.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["style", "class"],
    });
  }

  /**
   * Cancela a chamada em andamento clicando no botão de desligar.
   * @param {string} callId - O ID da chamada a ser cancelada.
   * @returns {Promise<boolean>} `true` se a chamada foi cancelada com sucesso.
   */
  async function cancelCall(callId) {
    if (!callId) {
      console.warn("[Assystant] Tentativa de cancelar chamada sem callId");
      return false;
    }

    if (currentCallId !== callId) {
      console.warn(
        `[Assystant] Tentativa de cancelar chamada ${callId}, mas a chamada atual é ${currentCallId}`
      );

      // Se não há chamada ativa, considera como sucesso
      return currentCallId === null;
    }

    // Procura pelo botão de desligar com retry
    const maxRetries = 3;
    const retryDelay = 300;

    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      const hangUpButtons = document.querySelectorAll(SELECTORS.HANG_UP_BUTTON);

      for (const button of hangUpButtons) {
        if (isElementVisible(button)) {
          console.log(`[Assystant] Cancelando chamada ${callId}`);

          button.click();

          notifyCallEnded(callId);

          return true;
        }
      }

      if (attempt < maxRetries) {
        console.log(
          `[Assystant] Botão de desligar não encontrado (tentativa ${attempt}/${maxRetries}), tentando novamente...`
        );

        await delay(retryDelay);
      }
    }

    console.warn(
      `[Assystant] Botão de desligar não encontrado para cancelar chamada ${callId} após ${maxRetries} tentativas`
    );

    // Limpa o estado mesmo sem encontrar o botão
    cleanupHangUpObserver();

    currentCallId = null;
    return false;
  }

  /**
   * Força o recarregamento da página e armazena a chamada pendente para retry.
   * @param {*} payload - O payload da chamada a ser executada após o reload.
   * @returns {Promise<void>}
   */
  async function forcePageReloadAndRetry(payload) {
    console.log(
      "[Assystant] Forçando recarregamento da página para recuperar interface..."
    );

    // Armazena a chamada pendente no sessionStorage para recuperar após reload
    try {
      sessionStorage.setItem("assystant_pending_call", JSON.stringify(payload));

      console.log("[Assystant] Chamada pendente salva, recarregando página...");
    } catch (error) {
      console.error("[Assystant] Erro ao salvar chamada pendente:", error);
    }

    // Recarrega a página
    window.location.reload();
  }

  /**
   * Aguarda até que o dialpad esteja disponível no DOM.
   * @returns {Promise<boolean>} `true` se o dialpad foi encontrado, `false` em caso de timeout.
   */
  async function waitForDialpadReady() {
    return new Promise((resolve) => {
      const timeout = 10000; // 10 segundos de timeout
      const checkInterval = 100; // Verifica a cada 100ms

      let elapsed = 0;

      const checkDialpad = () => {
        const dialButton = document.querySelector(SELECTORS.DIAL_BUTTON);
        const displayInput = document.querySelector(SELECTORS.PHONE_DISPLAY);

        if (dialButton && displayInput) {
          console.log("[Assystant] Dialpad detectado e pronto");
          resolve(true);

          return;
        }

        elapsed += checkInterval;
        if (elapsed >= timeout) {
          console.warn("[Assystant] Timeout aguardando dialpad");
          resolve(false);

          return;
        }

        setTimeout(checkDialpad, checkInterval);
      };

      checkDialpad();
    });
  }

  /**
   * Verifica e executa chamada pendente após reload da página.
   * @returns {Promise<void>}
   */
  async function checkAndExecutePendingCall() {
    try {
      const pendingCallData = sessionStorage.getItem("assystant_pending_call");
      if (!pendingCallData) {
        return;
      }

      // Remove o item do sessionStorage
      sessionStorage.removeItem("assystant_pending_call");

      const payload = JSON.parse(pendingCallData);
      console.log(
        "[Assystant] Chamada pendente detectada após reload, aguardando dialpad..."
      );

      // Aguarda o dialpad estar pronto
      const dialpadReady = await waitForDialpadReady();

      if (!dialpadReady) {
        console.error(
          "[Assystant] Dialpad não ficou disponível após reload, abortando chamada pendente"
        );
        return;
      }

      console.log(
        "[Assystant] Retomando execução da chamada pendente:",
        payload.numberToDial
      );

      // Executa a chamada pendente
      await executeCall(payload);
    } catch (error) {
      console.error("[Assystant] Erro ao processar chamada pendente:", error);
      // Limpa o sessionStorage em caso de erro
      sessionStorage.removeItem("assystant_pending_call");
    }
  }

  /**
   * Valida o payload de iniciação de chamada.
   * @param {*} payload - O payload a ser validado.
   * @returns {boolean} `true` se o payload for válido, caso contrário `false`.
   */
  function validateCallPayload(payload) {
    if (
      !payload ||
      !payload.numberToDial ||
      !payload.callType ||
      !payload.callId
    ) {
      console.error(
        "[Assystant] Payload de iniciação de chamada inválido:",
        payload
      );

      return false;
    }

    return true;
  }

  /**
   * Lida com a sequência de chamada URA enviando ID do evento e destino via DTMF.
   * @param {*} settings - As configurações utilizadas para a realização da chamada URA.
   * @param {*} destination - O número de destino a ser enviado via DTMF.
   * @param {*} eventId - O ID do evento a ser enviado via DTMF.
   * @returns
   */
  async function handleUraCallSequence(settings, destination, eventId) {
    if (!eventId) {
      console.warn(
        "[Assystant] Tentativa de chamada URA sem ID de evento fornecido"
      );

      alert(
        "[Assystant] ID do evento (chamado) não fornecido, abortando a ligação."
      );

      return;
    }

    const uraDelayMs = settings.uraDelaySec * 1000;

    // Aguarda a URA atender
    console.log(`[Assystant] Aguardando ${uraDelayMs}ms pela URA...`);
    await delay(uraDelayMs);

    // Envia o ID do evento
    console.log("[Assystant] Enviando ID do Evento via DTMF...");
    const eventSequence = eventId + DTMF.TERMINATOR;
    if (!(await sendDTMFSequence(eventSequence, settings.dtmfSpeedMs))) {
      console.error("[Assystant] Falha ao enviar ID do evento");
      return;
    }

    // Aguarda o próximo prompt
    console.log(
      `[Assystant] Aguardando ${uraDelayMs}ms para enviar o número de destino...`
    );

    await delay(uraDelayMs);

    // Envia o número de destino
    console.log("[Assystant] Enviando número de destino via DTMF...");

    const numberSequence = destination + DTMF.TERMINATOR;
    if (await sendDTMFSequence(numberSequence, settings.dtmfSpeedMs)) {
      console.log("[Assystant] Sequência URA completa.");
      return true;
    } else {
      console.error("[Assystant] Falha ao enviar número de destino");
      return false;
    }
  }

  /**
   * Executa a chamada com base no payload fornecido.
   * @param {*} payload - O payload contendo informações da chamada.
   * @returns {Promise<Object>} Status da execução.
   */
  async function executeCall(payload) {
    // Previne execução simultânea
    if (callExecutionInProgress) {
      console.warn(
        "[Assystant] Execução de chamada já em andamento, abortando."
      );

      return { status: "error", message: "EXECUTION_IN_PROGRESS" };
    }

    if (!validateCallPayload(payload)) {
      return { status: "error", message: "INVALID_PAYLOAD" };
    }

    callExecutionInProgress = true;

    try {
      const { numberToDial, destination, callType, eventId, callId } = payload;
      console.log(
        `[Assystant] Iniciando chamada do tipo ${callType} para ${numberToDial} (ID: ${callId})`
      );

      // Verifica se já há uma chamada ativa
      if (currentCallId) {
        console.warn(
          `[Assystant] Já existe uma chamada ativa (${currentCallId}), limpando estado anterior`
        );

        cleanupHangUpObserver();
      }

      // Atualiza o ID da chamada atual
      currentCallId = callId;

      // Carrega configurações sob demanda
      const settings = await loadSettings();
      if (!settings || Object.keys(settings).length === 0) {
        console.error("[Assystant] Falha ao carregar configurações.");

        alert(
          "[Assystant] É necessário configurar o Assystant antes de realizar chamadas."
        );

        currentCallId = null;
        return { status: "error", message: "SETTINGS_NOT_CONFIGURED" };
      }

      // Inicia a ligação
      const success = await dialPhoneNumber(numberToDial);
      if (!success) {
        console.error(
          "[Assystant] Falha ao discar o número, tentando recarregar página..."
        );

        currentCallId = null;

        // Força reload da página e tenta novamente
        await forcePageReloadAndRetry(payload);

        return { status: "error", message: "DIAL_FAILED_RELOADING" };
      }

      // Configura o observador para detectar quando a chamada é encerrada
      setupHangUpObserver(callId);

      // Se a chamada for do tipo URA, é necessário enviar a sequência (ID do evento e destino) via DTMF
      if (callType === CALL_TYPES.URA) {
        await handleUraCallSequence(settings, destination, eventId);
      }

      return { status: "success" };
    } catch (error) {
      console.error("[Assystant] Erro ao executar chamada:", error);

      currentCallId = null;

      cleanupHangUpObserver();

      return {
        status: "error",
        message: "EXECUTION_ERROR",
        error: error.message,
      };
    } finally {
      callExecutionInProgress = false;
    }
  }

  /**
   * Lida com mensagens recebidas do background script.
   * @param {*} message - A mensagem recebida.
   * @param {*} _sender - O remetente da mensagem.
   * @param {*} sendResponse - Função para enviar resposta.
   * @returns {boolean} Indica se a resposta será enviada de forma assíncrona.
   */
  function onMessageReceived(message, _sender, sendResponse) {
    if (!message || !message.action) {
      sendResponse({ status: "error", message: "INVALID_MESSAGE" });
      return false;
    }

    if (message.action === MESSAGE_ACTIONS.EXECUTE_DIAL) {
      executeCall(message.data)
        .then((result) => {
          sendResponse(result || { status: "success" });
        })
        .catch((error) => {
          console.error(
            `[Assystant] Erro ao processar a ação ${message.action}:`,
            error
          );

          sendResponse({
            status: "error",
            message: "EXECUTE_DIAL_ERROR",
            error: error.message,
          });
        });

      return true; // Indica resposta assíncrona
    }

    if (message.action === MESSAGE_ACTIONS.CANCEL_CALL) {
      cancelCall(message.data?.callId)
        .then((success) => {
          sendResponse({
            status: success ? "success" : "error",
            message: success ? undefined : "CANCEL_FAILED",
          });
        })
        .catch((error) => {
          console.error(`[Assystant] Erro ao cancelar chamada:`, error);

          sendResponse({
            status: "error",
            message: "CANCEL_ERROR",
            error: error.message,
          });
        });

      return true; // Indica resposta assíncrona
    }

    // Ação desconhecida
    console.warn("[Assystant] Ação de mensagem desconhecida:", message.action);
    sendResponse({ status: "error", message: "UNKNOWN_ACTION" });
    return false;
  }

  /**
   * Ponto de entrada para inicializar o content script.
   */
  function init() {
    chrome.runtime.onMessage.addListener(onMessageReceived);

    // Verifica se há chamada pendente após reload
    if (document.readyState === "complete") {
      checkAndExecutePendingCall();
    } else {
      window.addEventListener("load", () => {
        checkAndExecutePendingCall();
      });
    }
  }

  init();
})();
