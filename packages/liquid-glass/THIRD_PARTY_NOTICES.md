# Third-party notices

liquid-glass includes code ported from other projects. Their licences are
reproduced here, as those licences require.

## unzoid/liquid-glass

<https://github.com/unzoid/liquid-glass>

The lifted thumb of a switch and of a slider is a port of that library's
work: how the thumb is drawn (its `composeThumb` shader and the helpers it
uses), the look's default numbers, and how the thumb moves (its springs, its
lift, and its switch and slider machines). The ported files say so at the
top:

- `src/render/shaders/thumb.frag.glsl`
- `src/thumb/look.ts`
- `src/thumb/shade.ts`
- `src/thumb/spring.ts`
- `src/thumb/motion.ts`
- `src/thumb/switch-machine.ts`
- `src/thumb/slider-machine.ts`

So is a surface drawn as one body of glass (a button, a menu, a dialog): how
it is drawn (the same shader's path for a lone body, in `thumb.frag.glsl`
compiled with `SURFACE`), its materials' default numbers, how a pressed
surface moves (its press machine, press light, pull and stretch), and how a
dialog and a menu arrive and leave (their springs and what each frame of them
is):

- `src/surface/look.ts`
- `src/surface/shade.ts`
- `src/surface/press.ts`
- `src/surface/panel.ts`

`@liquid-glass/design-system` ports the outline that library's stylesheet
gives a switch's track and thumb (`src/lib/continuousCapsule.ts`), and
follows its switch and slider components in how presses are handled.

```
MIT License

Copyright (c) 2026 Glass HQ
Copyright (c) 2026 unzoid

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
