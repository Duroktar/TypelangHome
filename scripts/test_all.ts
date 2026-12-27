import { parseRunnerArgs, runTestSuites } from './test_runner';

const args = process.argv.slice(2);
const parsed = parseRunnerArgs(args);

runTestSuites({ ...parsed, all: true })
  .then(res => {
    if (res.passed) {
      console.log('\n🎉 All compiler, Core IR, LLVM, type-check, CLI, codegen, and example tests passed!');
      process.exit(0);
    } else {
      console.log('\n❌ Some tests failed.');
      process.exit(1);
    }
  })
  .catch(err => {
    console.error('Fatal error running full test suite:', err);
    process.exit(1);
  });
