import '@testing-library/jest-dom/vitest';
import { configure } from '@testing-library/react';

// findBy*/waitFor default to 1 s, which a loaded CI runner or a busy laptop
// can exceed while a screen awaits its mocked fetches (App.test and
// MyWork.test each failed once that way and passed on rerun). 5 s keeps
// real hangs failing while removing the timing flake.
configure({ asyncUtilTimeout: 5000 });
