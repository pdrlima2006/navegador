# PE Browser

Navegador funcional baseado em **Electron** (motor Chromium real — não uma simulação),
desenvolvido para atender ao requisito de otimização para monitor conectado via
adaptador USB 3.0 para HDMI, em um computador com AMD Ryzen 5 5600GT / Radeon Vega
integrada / Windows 11.

## Por que Electron, e não um fork nativo do Chromium

Um fork nativo completo do Chromium (compilado do zero) exige dezenas de GB de
código-fonte, ferramentas específicas do Google (`depot_tools`) e, tipicamente, várias
horas de build em uma máquina dedicada — isso não é algo que pode ser produzido dentro
desta conversa. O Electron resolve isso de forma honesta: ele **embute o Chromium de
verdade**, então o PE Browser roda o mesmo motor de renderização, o mesmo pipeline de
GPU e o mesmo decodificador de vídeo que qualquer navegador baseado em Chromium — não
é uma maquete. O que construí aqui é a aplicação completa em volta desse motor: abas,
barra de endereço, o sistema de perfis gráficos e o diagnóstico de hardware.

## Como cada parte do requisito foi implementada

**1. Hardware de vídeo / identificação sem presumir tecnologia**
`src/diagnostics/gpuDetect.js` consulta o WMI do Windows via PowerShell
(`Get-CimInstance Win32_VideoController`, `Win32_PnPSignedDriver`, `Get-PnpDevice`) —
leitura pura, nenhuma instalação ou alteração de driver. A GPU AMD é identificada por
correspondência de nome/fabricante; o adaptador USB é identificado por um critério
estrutural (`PNPDeviceID` começando com `USB\` em vez de `PCI\`) **e** por uma lista
ampla de fabricantes/tecnologias conhecidas (DisplayLink, Silicon Motion, Fresco Logic
etc.), sem presumir qual delas está presente na máquina do usuário.

**2. Sistema inteligente de renderização**
As flags de GPU do Chromium (`main.js`, função `applyProfileSwitches`) são aplicadas
apenas quando o usuário escolhe explicitamente PERFORMANCE ou COMPATIBILITY — em AUTO,
nenhuma flag extra é usada e o Chromium decide sozinho. A GPU USB nunca é usada como
decodificador: isso está descrito explicitamente na própria tela de diagnóstico.

**3. Otimização para YouTube**
`backgroundThrottling: false` em todas as abas garante que o vídeo não sofra
redução de prioridade ao perder o foco da janela. Fullscreen HTML5
(`enter-html-full-screen` / `leave-html-full-screen`) redimensiona a aba para ocupar a
janela inteira e também aciona o fullscreen do sistema operacional. Frames perdidos e
resolução são lidos pela API padrão `HTMLVideoElement.getVideoPlaybackQuality()` — dado
real, não estimado.

**4. Modo USB DISPLAY OPTIMIZATION**
Toggle na barra de ferramentas (`chrome.js`/`chrome.css`) que remove transições,
animações e `backdrop-filter` **apenas da interface do próprio navegador** — nunca do
conteúdo das abas, preservando a qualidade original do vídeo.

**5. Diagnóstico avançado — página VIDEO & GPU DIAGNOSTICS**
`src/ui/diagnostics.html/.css/.js`, atualizada a cada 2,5 s, com três seções
claramente separadas: decodificação de vídeo, renderização da interface e
saída/composição para o monitor — exatamente a distinção pedida no requisito. Onde um
dado não pode ser obtido com confiabilidade (ex.: codec exato negociado pelo YouTube),
a página diz isso explicitamente em vez de inventar um valor, e oferece atalhos reais
para `chrome://gpu` e `chrome://media-internals` para o detalhamento completo.

**6. Perfis AUTO / PERFORMANCE / COMPATIBILITY**
Seletor na barra de ferramentas. Como flags de GPU só têm efeito em um novo processo,
trocar de perfil exibe um aviso com o botão **Reiniciar agora** (`app.relaunch()`).

**7. Regras obrigatórias**
Nenhuma flag de sandbox/segurança do Chromium é tocada; as únicas flags usadas
(`enable-gpu-rasterization`, `enable-zero-copy`, `disable-gpu-rasterization`) são
flags documentadas e não-experimentais do próprio Chromium, aplicadas apenas sob
escolha explícita do usuário. Nenhum driver é instalado ou modificado — os módulos de
diagnóstico fazem apenas leitura. Erros de consulta ao WMI são exibidos, não
escondidos. A GPU AMD e o adaptador USB são sempre reportados como entidades
separadas.

**8. Resultado esperado**
A aplicação prioriza reprodução estável (perfis + modo USB DISPLAY OPTIMIZATION) e
baseia qualquer afirmação na tela de diagnóstico em dados coletados em tempo real,
nunca em configurações genéricas.

## Estrutura de arquivos

```
pe-browser/
  package.json
  main.js                      processo principal: janela, abas, perfis, IPC
  preload.js                   ponte segura (contextBridge) para a interface
  src/
    diagnostics/
      gpuDetect.js              diagnóstico de GPU/adaptador USB via WMI (Windows)
      systemMonitor.js          CPU, RAM, frames perdidos, resumo da GPU do Chromium
    profiles/
      profileManager.js         persistência do perfil escolhido
    ui/
      chrome.html / .css / .js        barra de ferramentas e abas
      diagnostics.html / .css / .js   página VIDEO & GPU DIAGNOSTICS
```

## Como executar (na máquina Windows 11 de referência)

1. Instale o [Node.js LTS](https://nodejs.org) (18 ou superior), se ainda não tiver.
2. Dentro da pasta `pe-browser`, abra um terminal e rode:
   ```
   npm install
   npm start
   ```
   O `npm install` baixa o Electron (motor Chromium) — isso só precisa ser feito uma
   vez.
3. A janela abrirá já com o YouTube carregado. Clique em **Diagnóstico** na barra de
   ferramentas para abrir a página VIDEO & GPU DIAGNOSTICS.

## Como gerar um instalador Windows (opcional)

```
npm run dist:win
```
Isso usa o `electron-builder` para empacotar um instalador `.exe` (NSIS). Recomendo
rodar esse comando diretamente na máquina Windows de destino, que é onde o
`electron-builder` tem acesso nativo às ferramentas de empacotamento do Windows.

## Limitações conhecidas (ditas explicitamente, não escondidas)

- O diagnóstico de GPU/adaptador USB via WMI só funciona no Windows — é exatamente o
  sistema operacional da máquina de referência, mas a aplicação detecta e avisa
  graciosamente se rodar em outro SO (foi testado neste ambiente Linux de
  desenvolvimento: o código corretamente reporta "não suportado nesta plataforma" em
  vez de falhar ou inventar dados).
- A disponibilidade de `chrome://media-internals` dentro de uma janela Electron
  depende da versão do Electron/Chromium embutida. Caso não carregue, use o atalho
  `chrome://gpu` (com suporte mais consistente) ou abra o mesmo endereço em uma
  instalação separada do Google Chrome na mesma máquina.
- O codec exato (VP9/H.264/AV1) que o YouTube está usando em um dado momento não é
  exposto de forma simples e estável pela página — por isso a tela de diagnóstico não
  tenta adivinhar esse valor, e aponta para `chrome://media-internals` como fonte
  autoritativa.
- Este MVP cobre exatamente os 8 pontos do requisito (navegação básica, abas, perfis,
  modo USB DISPLAY OPTIMIZATION, diagnóstico). Funcionalidades de um navegador
  completo que não foram pedidas no requisito — histórico persistente, favoritos,
  extensões — não foram implementadas nesta rodada.
