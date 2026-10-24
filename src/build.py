# Inlines clean.js into main.src.js and writes ../main.js (Obsidian loads a single file).
import os
d=os.path.dirname(os.path.abspath(__file__))
core=open(os.path.join(d,'clean.js')).read().replace("'use strict';","",1)
out=os.path.join(os.path.dirname(d),'main.js')
open(out,'w').write(open(os.path.join(d,'main.src.js')).read().replace('/*__CLEAN__*/',core))
print('wrote',out)
