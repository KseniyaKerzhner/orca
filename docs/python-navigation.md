# Orca Python для Windows

Orca Python устанавливается отдельно от Orca и использует свой профиль. Установщик x64 включает Pyright, поэтому для навигации не требуется отдельно ставить Node.js или Pyright. Откройте локальный Python-проект. Для перехода в зависимости проекту нужно его Python-окружение.

## Навигация в редакторе

| Сочетание                 | Действие                                                                 |
| ------------------------- | ------------------------------------------------------------------------ |
| Ctrl + левый клик, Ctrl+B | Перейти к определению в проекте, зависимостях или стандартной библиотеке |
| Ctrl+Shift+B              | Перейти к объявлению типа                                                |
| Alt+F7, Ctrl+Alt+F7       | Найти использования символа                                              |
| Ctrl+Shift+F7             | Подсветить использования в текущем файле. Esc снимает подсветку          |
| Ctrl+F12                  | Открыть список символов текущего файла                                   |
| Ctrl+Alt+Shift+N          | Найти символ проекта                                                     |
| Ctrl+Alt+←, Ctrl+Alt+→    | Вернуться назад или перейти вперёд по истории редактора                  |

Переход к реализации (Ctrl+Alt+B) и переход к родительскому методу (Ctrl+U) пока не реализованы. Оба сочетания поиска использований открывают общий список результатов Monaco.

## Установка и обновление

Скачайте `Orca-Python-*-windows-x64-setup.exe` со страницы Releases форка. Следующие версии устанавливаются поверх Orca Python. Обновления устанавливаются вручную из релизов форка.

## Сборка установщика

В Windows настройте инструменты для сборки Orca, включая Rust и Visual Studio Build Tools. Подготовьте распакованный npm-пакет `pyright@1.1.414` с файлами `package.json`, `langserver.index.js` и каталогом `dist`.

```powershell
pnpm install --frozen-lockfile
pnpm -C mobile install --frozen-lockfile
$env:ORCA_PYRIGHT_PACKAGE_DIR = 'C:\path\to\pyright\package'
$env:ORCA_LOCAL_BUILD_VERSION = '1.4.304-python.1'
pnpm run build:release
pnpm run ensure:electron-runtime
pnpm exec electron-builder --config config/orca-python-builder.config.cjs --win --x64 --publish never
```

Установщик появится в `dist/orca-python`. Официальная подпись Orca этой сборке не передаётся.
