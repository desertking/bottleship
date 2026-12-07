import json,hashlib,pefile,sys
path=sys.argv[1]; exe=sys.argv[2]
sig=json.load(open(path))
pe=pefile.PE(exe); img=pe.get_memory_mapped_image(); base=pe.OPTIONAL_HEADER.ImageBase
h=hashlib.sha256(); tot=0
for a,b in sig['ranges']:
    a=int(a,16); b=int(b,16); h.update(img[a-base:b-base]); tot+=b-a
sig['sha256']=h.hexdigest(); sig['bytes']=tot
json.dump(sig,open(path,'w'))
print('Signatur', tot, 'Byte', sig['sha256'][:16])
