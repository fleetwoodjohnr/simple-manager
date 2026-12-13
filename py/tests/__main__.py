"""python3 -m tests (from py/): the sidecar's tests and the original tests of the code it reuses."""
import os
import sys
import unittest

here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path[:0] = [os.path.join(here, "vendor"), here]
result = unittest.TextTestRunner(verbosity=1).run(unittest.defaultTestLoader.discover(os.path.join(here, "tests"), top_level_dir=here))
sys.exit(not result.wasSuccessful())
