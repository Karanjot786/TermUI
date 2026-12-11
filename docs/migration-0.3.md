# Migration to 0.3.0

0.3.0 removes widgets and components that nothing in the repo used: no package, example, starter template, registry component or doc imported them. It also removes the deprecated duplicates in `@termuijs/ui` that had a canonical version in `@termuijs/widgets`. This page lists every removal and what to use instead.

Removed modules also drop out of the `termuijs add` registry the next time it is built. If you need one, copy its source from the 0.2.0 tag (`packages/widgets/src/...` or `packages/ui/src/...`) into your project. Each file only depends on `@termuijs/core` and the `Widget` base class from `@termuijs/widgets`.

## `@termuijs/ui`: deprecated duplicates removed

These were marked `@deprecated` in 0.2.0. The names `Slider`, `RangeInput`, `Divider`, `Tree` and `CommandPalette` are still exported from `@termuijs/ui`, but they now re-export the `@termuijs/widgets` classes, so the constructors change.

| Removed | Use instead |
|---|---|
| ui `Slider` | `Slider` from `@termuijs/widgets` (also re-exported from `@termuijs/ui`) |
| ui `RangeInput` | `RangeInput` from `@termuijs/widgets` (also re-exported) |
| ui `Divider` | `Divider` or `Rule` from `@termuijs/widgets` (`Divider` is re-exported) |
| ui `Tree` | `Tree` from `@termuijs/widgets` (also re-exported) |
| ui `CommandPalette` | `CommandPalette` from `@termuijs/widgets` (also re-exported) |
| ui `Breadcrumb`, `BreadcrumbItem`, `BreadcrumbOptions` | `Breadcrumbs` from `@termuijs/widgets` |

`ChatThread` in `@termuijs/ui` stays. The AI Assistant starter template uses its `addThreadWidget` and `removeThreadWidget` methods, which the widgets `ChatThread` does not have.

### Slider and RangeInput

The widgets versions take a label first. `onChange` is gone from `Slider`; read `getValue()` after a key.

```ts
// before
import { Slider, RangeInput } from '@termuijs/ui'
const volume = new Slider({}, { min: 0, max: 100, value: 50, onChange: v => setVolume(v) })
const price = new RangeInput({}, { min: 0, max: 500, low: 50, high: 200 })

// after
import { Slider, RangeInput } from '@termuijs/widgets'
const volume = new Slider('Volume', {}, { min: 0, max: 100, value: 50 })
volume.handleKey(event)
setVolume(volume.getValue())
const price = new RangeInput('Price', {}, { min: 0, max: 500, low: 50, high: 200 })
```

### Divider

```ts
// before
import { Divider } from '@termuijs/ui'
new Divider({ title: 'Section', color })

// after
import { Divider } from '@termuijs/widgets'
new Divider({ height: 1 }, { label: 'Section', color })
```

### Tree

The widgets `Tree` takes an options object with `nodes`, and its methods are `movePrev`, `moveNext`, `toggle`, `expand` and `collapse`. Call `handleKey` to let it process keys itself, including Enter for `onSelect`. Node `icon` is not supported; put the icon in `label`.

```ts
// before
import { Tree } from '@termuijs/ui'
const tree = new Tree(nodes, { activeColor, onSelect })
tree.selectNext(); tree.toggleExpand(); tree.confirm()

// after
import { Tree } from '@termuijs/widgets'
const tree = new Tree({ nodes, onSelect }, { flexGrow: 1 })
tree.moveNext(); tree.toggle(); tree.handleKey('enter')
```

### CommandPalette

The widgets `CommandPalette` takes `{ commands }` and requires an `action` per command. `shortcut`, `category`, `children` and `fuzzyMatch` are not supported.

```ts
// before
import { CommandPalette } from '@termuijs/ui'
new CommandPalette([{ id: 'open', label: 'Open file', action: openFile }])

// after
import { CommandPalette } from '@termuijs/widgets'
new CommandPalette({ commands: [{ id: 'open', label: 'Open file', action: openFile }] })
```

### Breadcrumb

```ts
// before
import { Breadcrumb } from '@termuijs/ui'
new Breadcrumb({ items: [{ label: 'Home' }, { label: 'Docs' }] })

// after
import { Breadcrumbs } from '@termuijs/widgets'
new Breadcrumbs(['Home', 'Docs'])
```

## `@termuijs/ui`: unused components removed

| Removed | Reason | Use instead |
|---|---|---|
| `TextArea`, `TextAreaOptions` | Duplicate | `MultilineTextInput` |
| `SearchableSelect`, `SearchableSelectOption`, `SearchableSelectOptions` | Duplicate | `Combobox` (same `{ label, value }` options) or `Autocomplete` |
| `ContentSwitcher` | Duplicate | `Pages` (`switchTo(name)`), or toggle `visible` on children |
| `SetupFlow`, `SetupFlowOptions`, `SetupStep` | Duplicate | `Wizard` |
| `Disclosure`, `DisclosureOptions` | Duplicate | `Collapsible` or `Accordion` from `@termuijs/widgets` |
| `FormBuilder`, `useForm`, `FormContext`, `FormBuilderProps`, `FormContextValue` | Unfinished: a context that only exposed `submit()` | `Form`, or `createContext` from `@termuijs/jsx` |
| `Draggable`, `Droppable`, `DraggableProps`, `DroppableProps` | Unfinished: JSX wrappers that dropped their children | `DraggableWidget`, `DroppableWidget` from `@termuijs/widgets` |
| `QuizPrompt`, `QuizPromptOptions`, `QuizQuestion`, `QuizResult` | Niche | `Select` or `RadioGroup` per question |
| `SurveyPrompt`, `SurveyPromptOptions`, `SurveyQuestion` | Niche | `Wizard` or `Form` |
| `SnippetPrompt`, `SnippetPromptOptions` | Niche | `Form` |
| `BasicAuthPrompt`, `BasicAuthCredentials`, `BasicAuthPromptOptions` | Niche | `TextInput` plus `PasswordInput`, or `Form` |
| `EmailInput`, `EmailInputOptions` | Niche | `TextInput` with `validateInput` |
| `Rating`, `RatingOptions` | Niche | `ScalePrompt` or `Slider` |

## `@termuijs/widgets`: unused widgets removed

| Removed | Reason | Use instead |
|---|---|---|
| `Canvas` | Duplicate | `BrailleCanvas` |
| `Definition`, `DefinitionPair`, `DefinitionOptions` | Duplicate | `KeyValue` |
| `LoggerPanel`, `LoggerPanelOptions`, `LogEntry`, `LogLevel` | Duplicate | `LogView` |
| `NotificationBadge`, `NotificationBadgeOptions`, `BadgePosition` | Duplicate | `Badge` |
| `PerformanceOverlay` | Unfinished: displayed stats nothing fed it | `FPSCounter` |
| `Masonry`, `MasonryOptions` | Unfinished: read heights from an untyped test-only property | `Columns` or `Grid` |
| `Workspace`, `WorkspaceLayout`, `WorkspaceOptions`, `WorkspaceStorage` | Unfinished: not a widget, layouts typed as `unknown[]` | `@termuijs/store` to persist layout state |
| `QRCode`, `QRCodePattern`, `QRCodeOptions`, `QRCodePatternOptions` | Misleading: drew a decorative pattern, not a scannable code | A QR library that outputs text, rendered with `Text` |
| `AspectRatio`, `AspectRatioOptions` | Niche | Set `width` and `height` on the child's style |
| `BulletChart`, `BulletChartOptions`, `BulletRange` | Niche | `Gauge`, `LineGauge` or `BarChart` |
| `CandlestickChart`, `CandlestickChartOptions`, `Candle` | Niche | `LineChart` or `BrailleCanvas` |
| `GanttChart`, `GanttChartOptions`, `GanttTask` | Niche | `Timeline` or `Table` |
| `Hexdump`, `HexdumpOptions` | Niche | `Code` or `Text` with your own formatting |
| `Knob`, `KnobOptions` | Niche | `Slider` |
| `Marquee` | Niche | `Text` with a `setInterval` that rotates the string |
| `RadarChart`, `RadarChartOptions`, `RadarSeries` | Niche | `BarChart` |
| `Watermark`, `WatermarkOptions` | Niche | `Text` with `dim: true` |
| `WorldMap` | Niche | `BrailleCanvas` |

## Kept although unused in the repo

These have no internal users either, but they are common building blocks, so 0.3.0 keeps them: `AreaChart`, `Avatar`, `Clock`, `DataGrid`, `Dock`, `EmptyState`, `FileExplorer`, `FPSCounter`, `Gradient`, `HeatMap`, `Histogram`, `Image`, `Kbd`, `LineGauge`, `LoadingDots`, `Meter`, `OrderedList`, `PieChart`, `PinInput`, `ProgressCircle`, `ScatterPlot`, `ShortcutBar`, `SplitPane`, `StackedBarChart`, `Stat`, `StatusBar`, `Stopwatch`, `TaskList`, `ThinkingBlock`, `Timeline`, `Tooltip`, `TreeTable`, `TypingIndicator`, `UnorderedList`, `Collapsible` in widgets, and `Announcer`, `Autocomplete`, `ButtonGroup`, `CheckboxGroup`, `ColorPicker`, `Combobox`, `ConfirmDialog`, `DatePicker`, `DateRangePicker`, `Drawer`, `EditablePrompt`, `KeyboardShortcuts`, `LinearPrompt`, `Listbar`, `MaskedInput`, `Pages`, `Pagination`, `PathInput`, `Popover`, `RadioGroup`, `ScalePrompt`, `SearchInput`, `SegmentedControl`, `SortPrompt`, `Spacer`, `TagInput`, `ThemeSwitcher`, `TimePicker`, `TooltipOverlay`, `TreeSelect`, `WelcomeScreen` in ui.
