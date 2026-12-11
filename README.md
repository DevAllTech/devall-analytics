# 📊 devall-analytics

Dashboard e planos: https://analytics.devalltech.com.br

**SDK oficial do DevAll Tech Analytics para aplicações JavaScript, TypeScript, React, React Native e Node.js.**  
Monitore eventos, erros e comportamentos da sua aplicação com facilidade.

[![npm version](https://img.shields.io/npm/v/devall-analytics.svg)](https://www.npmjs.com/package/devall-analytics)
![License](https://img.shields.io/npm/l/devall-analytics.svg)

---

## ✨ Recursos

- ✅ Envio de eventos categorizados (`error`, `warning`, `info`, `custom`, etc.)
- ✅ Registro de payloads personalizados
- ✅ Suporte a múltiplos ambientes (`dev`, `staging`, `prod`)
- ✅ Captura automática de informações básicas do dispositivo
- ✅ Compatível com browsers, Node.js e React Native
- ✅ Mesmas features e mesmo payload do SDK Flutter `devall_analytics`: identidade do usuário, sessões, breadcrumbs, captura global de erros, fila offline com reenvio, sampling, `onBeforeSend`, rate limit, lifecycle automático, consentimento, telas com duração, gzip, destinos adicionais e debug overlay (veja [Features](#-features-paridade-com-o-sdk-flutter))

---

## 🚀 Instalação

```bash
npm install devall-analytics
```

ou

```bash
yarn add devall-analytics
```

---

## 🛠️ Como usar

### 1. Inicialize com o token do seu projeto:

```ts
import { init } from "devall-analytics"

init("SEU_TOKEN_DO_PROJETO")
```

### 2. Envie um evento:

```ts
import {
  trackEvent,
  DevAllEventType,
  DevAllEnvironment,
} from "devall-analytics"

await trackEvent({
  type: DevAllEventType.ERROR,
  environment: DevAllEnvironment.DEV,
  category: "Login",
  message: "Erro ao autenticar usuário",
  payload: {
    email: "usuario@exemplo.com",
    erro: "senha inválida",
  },
})
```

O `deviceInfo` e o `deviceId` (persistente por instalação) são preenchidos
automaticamente. O `ip` é opcional e só é enviado quando informado.

---

## ⚙️ Configuração avançada

Passe um segundo argumento no `init`:

```ts
import { init, trackEvent, flush } from "devall-analytics"

init("SEU_TOKEN", {
  baseUrl: "https://api-logs.suaempresa.com/api/v1", // self-hosted / staging
  enableBatch: true,      // agrupa eventos em /events/batch
  batchSize: 20,          // flush automático a cada 20 eventos
  flushInterval: 15000,   // ...ou a cada 15s
  maxRetries: 3,          // tentativas em falha (backoff exponencial)
  // httpClient: minhaInstanciaAxios, // injeção p/ testes
})

// Em modo batch, force o envio do que está na fila:
await flush()
```

**Recursos:**

- ✅ URL da API configurável (self-hosted / staging)
- ✅ Retry automático com backoff exponencial (5xx e falhas de rede)
- ✅ Modo batch (`/events/batch`) com flush por tamanho e por tempo
- ✅ Truncamento automático de `message` em 500 caracteres
- ✅ `deviceId` persistente (browser: localStorage, RN: AsyncStorage, Node: arquivo)
- ✅ Instância `axios` injetável para testes

### Todas as opções do `init`

Os nomes e padrões são os mesmos do SDK Flutter (`devall_analytics`). Durações em milissegundos.

| Opção | Padrão | O que faz |
|---|---|---|
| `baseUrl` | `https://api-analytics.devalltech.dev/api/v1` | URL da API |
| `enableBatch` / `batchSize` / `flushInterval` | `false` / `10` / `30000` | Envio em lote |
| `maxRetries` | `3` | Tentativas em 5xx / falha de rede (backoff 1s, 2s, 4s...) |
| `enableOffline` | `true` | Guarda o que falhou e reenvia depois |
| `offlineRetryInterval` | `120000` | Intervalo do reenvio automático |
| `maxOfflineEvents` | `500` | Limite da fila offline (descarta os mais antigos) |
| `samplingRate` | `1.0` | Fração de eventos enviados (0.0-1.0) |
| `maxEventsPerMinute` | `0` | Rate limit (0 = desligado) |
| `maxBreadcrumbs` | `50` | Tamanho do buffer circular de breadcrumbs |
| `enableCompression` | `false` | gzip no corpo + `Content-Encoding: gzip` |
| `onBeforeSend` | — | Filtrar / modificar / bloquear eventos |
| `debug` | `false` | Log de debug + console (equivale ao `kDebugMode` do Flutter) |
| `storage` / `offlineStoragePath` | auto | Onde guardar fila offline e consentimento |

> Formato do payload: igual ao do SDK Flutter. Além de `deviceId`, `timestamp`, `type`, `environment`, `category`, `message`, `payload`, `deviceInfo` e `ip`, o evento leva (quando existirem) `userId`, `userTraits`, `sessionId`, `sessionStart`, `screen` e, nos eventos de erro, `breadcrumbs`.

---

## 🧭 Features (paridade com o SDK Flutter)

Tudo abaixo é opt-in, exceto a fila offline (liga por padrão, como no Flutter).

### Identificar o usuário

```ts
import { identify, clearIdentity, currentUserId } from "devall-analytics"

identify("user-123", { email: "ana@exemplo.com", name: "Ana" })
// ou
identify({ userId: "user-123", email: "ana@exemplo.com", name: "Ana" })

clearIdentity() // no logout
```

Todos os eventos passam a levar `userId` e `userTraits` (`email`/`name` entram em `userTraits`).

### Sessões

```ts
import { startSession, endSession, currentSessionId } from "devall-analytics"

startSession() // devolve o sessionId
endSession()
```

Enquanto houver sessão, os eventos levam `sessionId` e `sessionStart`. Com o lifecycle ligado (abaixo), a sessão começa e termina sozinha.

### Breadcrumbs

```ts
import { addBreadcrumb, clearBreadcrumbs } from "devall-analytics"

addBreadcrumb({ category: "ui", message: "Clicou em Pagar", data: { plano: "pro" } })
```

Buffer circular (padrão 50, `maxBreadcrumbs`). Os eventos de tipo `error` levam o rastro em `breadcrumbs`; cada evento enviado e cada `trackScreen` também deixam um breadcrumb.

### Captura global de erros

```ts
import { captureErrors, stopCapturingErrors } from "devall-analytics"

captureErrors()
```

Gera eventos `error` com categoria `crash.<origem>` (`payload.source`, `payload.stackTrace`, `payload.breadcrumbs`):

| Ambiente | Fonte | Categoria |
|---|---|---|
| Browser | `window` `error` | `crash.browser` |
| Browser / Node | `unhandledrejection` / `unhandledRejection` | `crash.promise` |
| Node | `uncaughtException` | `crash.process` |

O comportamento padrão é mantido: no browser o erro continua no console; no Node, se o SDK for o único listener, ele envia o evento (espera até 2 s) e encerra o processo com código 1, como o Node faria. Se a sua app já tem handler próprio, o SDK só observa.

### Conectividade e fila offline

Eventos que falham (rede ou 5xx depois dos retries) vão para uma fila e são reenviados no `init`, a cada `offlineRetryInterval` e, no browser, assim que o evento `online` dispara. 4xx não entra na fila (dado ruim).

```ts
import { retryOfflineEvents, offlinePendingCount, clearOfflineEvents } from "devall-analytics"

await retryOfflineEvents() // manual, ex.: NetInfo no React Native
await offlinePendingCount()
```

Armazenamento: `localStorage` (browser), `AsyncStorage` (React Native), memória (Node). No Node, `offlineStoragePath: "./devall-queue.json"` grava em arquivo e sobrevive a reinício. Também dá para passar `storage: { getItem, setItem, removeItem }`.

### Sampling e rate limit

```ts
init("TOKEN", { samplingRate: 0.25, maxEventsPerMinute: 60 })
```

### `onBeforeSend` (filtrar, modificar, bloquear)

```ts
import { init, addMiddleware } from "devall-analytics"

init("TOKEN", {
  onBeforeSend: (event) => {
    delete event.payload.password // modifica
    if (event.category === "ruido") return null // bloqueia
    return event
  },
})

addMiddleware(async (event) => event) // também em runtime; aceita async
```

`null` bloqueia; não retornar nada mantém o evento (alterado no lugar); middleware que lança exceção bloqueia o evento (falha fechada, para não vazar dado que devia ser mascarado).

### Lifecycle automático

```ts
import { enableLifecycleTracking, disableLifecycleTracking } from "devall-analytics"

enableLifecycleTracking()
```

Eventos `info` (categoria `lifecycle`, `payload.lifecycle_event`): `app_open`, `app_paused`, `app_resumed`, `app_detached`. Browser: `visibilitychange` e `pagehide`. Node: início do processo e `beforeExit`. Em `app_paused`/`app_detached` o lote pendente é enviado. React Native: ligue o `AppState` com `reportLifecycleEvent("app_paused")`.

### Consentimento (LGPD/GDPR)

```ts
import { setConsent, isConsentGranted } from "devall-analytics"

await setConsent(false) // nada é enviado enquanto estiver revogado
await isConsentGranted() // true | false | null (ainda não decidiu)
```

Modelo opt-out (liga até o usuário revogar). O valor é salvo no storage e vale depois de reiniciar.

### Telas e métricas de performance

```ts
import { trackScreen, endScreen } from "devall-analytics"

trackScreen("Home")
trackScreen("Perfil") // fecha "Home" e envia a métrica
```

Cada tela encerrada gera um evento `metric` (categoria `screen_view`, mensagem `Screen ended: Home`, `payload: { screen, durationMs }`). Os demais eventos levam `screen`.

### Compressão gzip

```ts
init("TOKEN", { enableCompression: true })
```

Corpo comprimido com `Content-Encoding: gzip` (Node: `zlib`; browser: `CompressionStream`). Sem suporte, envia sem comprimir.

### Destinos adicionais

```ts
import { addDestination } from "devall-analytics"

addDestination({
  name: "Sentry",
  sendEvent: async (event) => Sentry.captureMessage(event.message),
})
```

Cada evento enviado também vai para os destinos. Erro em um destino não atrapalha os outros nem o envio principal.

### Debug overlay

```ts
import { init, showDebugOverlay, getDebugLog } from "devall-analytics"

init("TOKEN", { debug: process.env.NODE_ENV !== "production" })
showDebugOverlay() // painel no canto da tela (só browser + debug)
```

No Node (e sem DOM) o `debug: true` imprime o log no console; `getDebugLog()` devolve as últimas 100 entradas.

### API em objeto

Todas as funções também estão em `DevAllAnalytics` (`DevAllAnalytics.trackEvent(...)`), espelhando a classe do Flutter.

---

## 🎯 Tipos de Evento

```ts
enum DevAllEventType {
  ERROR = "error",
  WARNING = "warning",
  INFO = "info",
  LOG = "log",
  METRIC = "metric",
  CUSTOM = "custom",
}
```

---

## 🌐 Ambientes

```ts
enum DevAllEnvironment {
  DEV = "dev",
  STAGING = "staging",
  PROD = "prod",
}
```

---

## 📦 Publicado por [DevAll Tech](https://devalltech.com.br)

Este pacote é mantido oficialmente pela equipe da **DevAll Tech**, empresa especializada em desenvolvimento de apps, sistemas e soluções digitais.

---

## 📝 Licença

MIT License © [DevAll Tech](https://devalltech.com.br)

---

Feito com 💙 por DevAll Tech
