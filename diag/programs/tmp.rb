require 'tmpdir'
require 'tempfile'
file = Tempfile.create('probe')
puts "ROW | Tempfile.create | #{Dir.tmpdir} | #{File.exist?(file.path) ? 'yes' : 'NO'} | #{File.realpath(file.path)} | "
