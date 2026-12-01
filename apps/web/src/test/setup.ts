import '@testing-library/jest-dom/vitest';
import { configure } from '@testing-library/react';

// findBy* and waitFor give up after 1 second by default. Screens load their
// code on demand (React.lazy) and fetch through mocked responses, which can
// take longer than that when the machine is busy (several suites in
// parallel, CI runners), so tests failed under load and passed on rerun.
// Five seconds keeps failures quick while removing that race.
configure({ asyncUtilTimeout: 5000 });
