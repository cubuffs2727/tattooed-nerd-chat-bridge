"""Convert the pilot's supported Teams HTML and Zoom rich-text formats."""
import json, sys, re, html
from html.parser import HTMLParser
from urllib.parse import urlsplit

def safe_url(value):
    try:
        u=urlsplit(value)
        return value if u.scheme in ('https','http') and u.hostname and not u.username and not u.password else None
    except ValueError: return None

def gif_url(value):
    url=safe_url(value)
    if not url: return None
    u=urlsplit(url)
    try:
        trusted=re.fullmatch(r'media\d*\.giphy\.com',u.hostname or '') and u.scheme=='https' and u.port in (None,443) and u.path.endswith('.gif')
    except ValueError:return None
    if not trusted:return None
    # Zoom can return a descriptive Giphy slug whose URL no longer serves bytes.
    # Only the known single-segment /media/<slug>-<id>/giphy.gif form is
    # rewritten. Canonical IDs and Giphy's multi-segment v1 URLs stay intact.
    match=re.fullmatch(r'/media/([A-Za-z0-9_]+(?:-[A-Za-z0-9_]+)*-([A-Za-z0-9]+))/giphy\.gif',u.path)
    return u._replace(path='/media/'+match[2]+'/giphy.gif').geturl() if match else url

def repository_url(value):
    url=safe_url(value)
    if not url:return None
    host=urlsplit(url).hostname.lower()
    return url if urlsplit(url).scheme=='https' and (host.endswith('.sharepoint.com') or host in ('1drv.ms','onedrive.live.com')) else None

def repository_links(text):
    for match in re.finditer(r'https://[^\s<>"\']+',text):
        url=match.group().rstrip('.,;!?)')
        if repository_url(url):yield match.start(),match.start()+len(url),url

# Zoom uses UTF-16 positions, as do its desktop and web editors.
def units(text): return len(text.encode('utf-16-le'))//2
class TeamsParser(HTMLParser):
    def __init__(self,attachments=None):
        self.attachments={a.get('id'):a for a in (attachments or [])};self.used_attachments=set()
        super().__init__(convert_charrefs=True);self.text='';self.spans=[];self.stack=[];self.lists=[];self.media=[];self.skip=0
    def newline(self):
        if self.text and not self.text.endswith('\n'):self.text+='\n'
    def handle_data(self,text):
        if not self.skip:
            # Pretty-print whitespace between HTML blocks isn't message content.
            if '\n' in text and not text.strip():return
            self.text+=text.replace('\xa0',' ')
    def handle_starttag(self,tag,attrs):
        a=dict(attrs)
        if tag in ('script','style'):self.skip+=1;return
        if self.skip:return
        if tag=='attachment':
            attachment=self.attachments.get(a.get('id'))
            if attachment:
                self.used_attachments.add(a.get('id'));self.add_attachment(attachment)
            return
        if tag=='br':self.text+='\n';return
        if tag=='emoji':self.text+=a.get('alt','');return
        if tag=='img':
            if a.get('itemtype')=='http://schema.skype.com/Emoji' or 'emoji' in a.get('class','').lower():self.text+=a.get('alt','')
            else:
                url=gif_url(a.get('src',''))
                if url:self.media.append({'url':url,'alt':a.get('alt','GIF')})
                else:self.text+=a.get('alt','')
            return
        if tag in ('p','div','li','blockquote','h1','h2','h3'):self.newline()
        if tag in ('ul','ol'):self.lists.append(tag)
        kinds=[]
        kind={'b':'Bold','strong':'Bold','i':'Italic','em':'Italic','u':'Underline','s':'Strikethrough','strike':'Strikethrough','del':'Strikethrough','blockquote':'Quote'}.get(tag)
        if kind:kinds.append((kind,''))
        if tag=='a' and safe_url(a.get('href','')):kinds.append(('AddLink',a['href']))
        if tag in ('h1','h2','h3'):kinds.append(('Paragraph',tag))
        if tag=='li' and self.lists:kinds.append(('NumberedList' if self.lists[-1]=='ol' else 'BulletedList',''))
        style=dict((k.strip().lower(),v.strip()) for k,v in re.findall(r'([\w-]+)\s*:\s*([^;]+)',a.get('style','')))
        if style.get('font-weight','') in ('bold','600','700','800','900'):kinds.append(('Bold',''))
        if style.get('font-style')=='italic':kinds.append(('Italic',''))
        if 'underline' in style.get('text-decoration',''):kinds.append(('Underline',''))
        for css,fmt in [('color','FontColor'),('background-color','BackgroundColor')]:
            val=style.get(css,'').lstrip('#')
            if re.fullmatch('[0-9a-fA-F]{6}',val):kinds.append((fmt,val.upper()))
        self.stack.append((tag,units(self.text),kinds))
    def handle_endtag(self,tag):
        if tag in ('script','style'):self.skip=max(0,self.skip-1);return
        if self.skip:return
        for i in range(len(self.stack)-1,-1,-1):
            if self.stack[i][0]==tag:
                for _,start,kinds in self.stack[i:]:
                    for kind,attr in kinds:
                        if units(self.text)>start:self.spans.append({'start_position':start,'end_position':units(self.text),'format_type':kind,'format_attr':attr})
                del self.stack[i:];break
        if tag in ('ul','ol') and self.lists:self.lists.pop()
        if tag in ('p','div','li','blockquote','h1','h2','h3'):self.newline()
    def add_attachment(self,attachment):
        url=repository_url(attachment.get('contentUrl',''))
        name=attachment.get('name') or 'Shared file'
        self.newline()
        if url:
            self.text+='📄 File: '
            start=units(self.text);self.text+=name
            self.spans.append({'start_position':start,'end_position':units(self.text),'format_type':'AddLink','format_attr':url})
            self.text+='\nOpen original in OneDrive / SharePoint'
        else:self.text+='[File: '+name+' — share a OneDrive or SharePoint link to open it across apps]'
        self.newline()
    def result(self):
        self.close();self.handle_endtag('root')
        for key,attachment in self.attachments.items():
            if key not in self.used_attachments:self.add_attachment(attachment)
        text=self.text.rstrip('\n')
        spans=[dict(s,end_position=min(s['end_position'],units(text))-1) for s in self.spans if s['start_position']<units(text)]
        return {'message':text,'rich_text':spans,'media':self.media}

def teams_to_zoom(message):
    body=message.get('body',{})
    if body.get('contentType')=='html':
        p=TeamsParser(message.get('attachments',[]));p.stack.append(('root',0,[]));p.feed(body.get('content',''));result=p.result()
    else:
        p=TeamsParser(message.get('attachments',[]));p.text=body.get('content','');result=p.result()
    for start,end,url in repository_links(result['message']):
        a,b=units(result['message'][:start]),units(result['message'][:end])-1
        if not any(s['format_type']=='AddLink' and s['start_position']<=a<=s['end_position'] for s in result['rich_text']):
            result['rich_text'].append({'start_position':a,'end_position':b,'format_type':'AddLink','format_attr':url})
    return result

def zoom_to_teams(m):
    text=m.get('message','');spans=m.get('rich_text',[])
    # API read responses use inclusive ends. Python indexes code points;
    # build the UTF-16 mapping so emoji don't move later style boundaries.
    offsets=[0]
    for c in text:offsets.append(offsets[-1]+units(c))
    normalized=[]
    for s in spans:
        start=s.get('start_position',0);end=s.get('end_position',-1)+1
        if not isinstance(start,int) or not isinstance(end,int) or end<=start:continue
        normalized.append((start,end,s.get('format_type'),s.get('format_attr','')))
    for a,b,url in repository_links(text):
        start,end=offsets[a],offsets[b]
        if not any(k=='AddLink' and x<=start<y for x,y,k,v in normalized):normalized.append((start,end,'AddLink',url))
    def inline(a,b):
        out='';previous=None
        for i in range(a,b):
            active=tuple((k,v) for start,end,k,v in normalized if start<=offsets[i]<end and k not in ('BulletedList','NumberedList','Paragraph','Quote','LeftIndent'))
            if active!=previous:
                if previous is not None:out+=''.join(close for _,close in reversed(tags(previous)))
                out+=''.join(op for op,_ in tags(active));previous=active
            out+=html.escape(text[i])
        if previous is not None:out+=''.join(close for _,close in reversed(tags(previous)))
        return out
    def tags(active):
        result=[]
        for kind,attr in active:
            tag={'Bold':'strong','Italic':'em','Underline':'u','Strikethrough':'s'}.get(kind)
            if tag:result.append(('<'+tag+'>','</'+tag+'>'))
            elif kind=='AddLink' and safe_url(attr):result.append(('<a href="'+html.escape(attr,quote=True)+'">','</a>'))
            elif kind in ('FontColor','BackgroundColor') and re.fullmatch('[A-Fa-f0-9]{6}',attr):result.append(('<span style="'+('color' if kind=='FontColor' else 'background-color')+':#'+attr+'">','</span>'))
        return result
    out=[];pos=0;list_tag=None
    for line in text.split('\n'):
        end=pos+len(line);formats=[(k,v) for a,b,k,v in normalized if a<=offsets[pos]<b]
        current='ul' if any(k=='BulletedList' for k,v in formats) else 'ol' if any(k=='NumberedList' for k,v in formats) else None
        if current!=list_tag:
            if list_tag:out.append('</'+list_tag+'>')
            if current:out.append('<'+current+'>')
            list_tag=current
        content=inline(pos,end)
        if current:out.append('<li>'+content+'</li>')
        else:
            heading=next((v for k,v in formats if k=='Paragraph' and v in ('h1','h2','h3')),None)
            tag=heading or ('blockquote' if any(k=='Quote' for k,v in formats) else 'p')
            if content:out.append('<'+tag+'>'+content+'</'+tag+'>')
            elif end<len(text):out.append('<br>')
        pos=end+1
    if list_tag:out.append('</'+list_tag+'>')
    media=[];file_links=[]
    for f in m.get('files',[]):
        url=repository_url(f.get('download_url',''))
        if url:file_links.append((url,f.get('file_name') or 'Shared file'))
        gif=gif_url(f.get('download_url',''))
        if gif:media.append(gif)
    for f in m.get('giphy_information',[]):
        gif=gif_url(f.get('giphy_download_url',''))
        if gif:media.append(gif)
        elif safe_url(f.get('giphy_view_url','')):out.append('<p><a href="'+html.escape(f['giphy_view_url'],quote=True)+'">View GIF</a></p>')
    if file_links:
        if re.fullmatch(r'.+ sent you a file',text):out=[]
        for url,name in dict(file_links).items():out.append('<p>File: <a href="'+html.escape(url,quote=True)+'">'+html.escape(name)+'</a></p>')
    if media:
        # The file placeholder is generated by Zoom, not authored message text.
        if re.fullmatch(r'.+ sent you a file',text):out=[]
        for url in dict.fromkeys(media):out.append('<p><img src="'+html.escape(url,quote=True)+'" alt="GIF"></p><p><a href="'+html.escape(url,quote=True)+'">View GIF</a></p>')
    return {'body':{'contentType':'html','content':''.join(out)},'media':list(dict.fromkeys(media))}

if __name__=='__main__':
    data=json.load(sys.stdin)
    result=teams_to_zoom(data['message']) if data['direction']=='teams' else zoom_to_teams(data['message'])
    json.dump(result,sys.stdout,ensure_ascii=False)
